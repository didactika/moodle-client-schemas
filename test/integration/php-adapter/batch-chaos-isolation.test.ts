import fs from 'fs';
import os from 'os';
import path from 'path';
import { extractBatchSignatures } from '../../../src/webservice-extractor/adapter/batch-signature-extractor';
import { BatchServiceItem } from '../../../src/webservice-extractor/interfaces/batch.interfaces';

const FIXTURE_MOODLE = path.resolve(__dirname, '../../fixtures/mock_moodle');

describe('Chaos Engineering Test: Surgical Crash Isolation (die / exit Recovery)', () => {
    // The decoy is planted in a private copy: writing into the shared fixture races with suites
    // that scan it concurrently in other Jest workers.
    let MOCK_MOODLE: string;

    beforeAll(() => {
        MOCK_MOODLE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'chaos_moodle_')), 'moodle');
        fs.cpSync(FIXTURE_MOODLE, MOCK_MOODLE, { recursive: true });
        const CHAOS_FILE = path.join(MOCK_MOODLE, 'mod/sample/classes/external/chaos_decoy_service.php');
        const phpContent = `<?php
class chaos_decoy_service {
    public static function execute_parameters() {
        die("CHAOS INJECTION: Fatal simulated process termination");
    }
}
`;
        fs.writeFileSync(CHAOS_FILE, phpContent, 'utf-8');

        // Moodle AJAX code often prints a JSON answer and dies; what it prints reaches the batch output.
        fs.writeFileSync(path.join(MOCK_MOODLE, 'mod/sample/classes/external/json_dying_service.php'), `<?php
class json_dying_service {
    public static function execute_parameters() {
        echo json_encode(['success' => true]) . "\\n" . "42\\n";
        die();
    }
}
`, 'utf-8');
        fs.writeFileSync(path.join(MOCK_MOODLE, 'mod/sample/classes/external/json_answer_service.php'), `<?php
class json_answer_service {
    public static function execute_parameters() {
        echo json_encode(['success' => true]);
        die();
    }
}
`, 'utf-8');

        // local_x_a uses local_x_helper without loading its file, so the JIT autoloader declares a stub
        // with that name; local_x_b then loads the real class, which PHP cannot redeclare.
        fs.mkdirSync(path.join(MOCK_MOODLE, 'local/x/classes/external'), { recursive: true });
        fs.writeFileSync(path.join(MOCK_MOODLE, 'local/x/classes/external/a.php'), `<?php
namespace local_x\\external;

class a extends \\core_external\\external_api {
    public static function execute_parameters() {
        return new \\core_external\\external_function_parameters([]);
    }

    public static function execute_returns() {
        return \\local_x_helper::b_returns();
    }
}
`, 'utf-8');
        fs.writeFileSync(path.join(MOCK_MOODLE, 'local/x/locallib.php'), `<?php
class local_x_helper extends \\core_external\\external_api {
    public static function b_parameters() {
        return new \\core_external\\external_function_parameters([]);
    }

    public static function b_returns() {
        return new \\core_external\\external_value(PARAM_TEXT, 'Label');
    }
}
`, 'utf-8');
    });

    afterAll(() => {
        fs.rmSync(path.dirname(MOCK_MOODLE), { recursive: true, force: true });
    });

    it('should isolate crash from die(), record error diagnostic, and successfully extract healthy services', async () => {
        const validItem: BatchServiceItem = {
            serviceName: 'mod_sample_get_items',
            classFile: 'mod/sample/classes/external/sample_service_with_exporter.php',
            classname: 'mod_sample\\external\\sample_service_with_exporter',
            methodname: 'get_items'
        };

        const chaosItem: BatchServiceItem = {
            serviceName: 'chaos_decoy_killer',
            classFile: 'mod/sample/classes/external/chaos_decoy_service.php',
            classname: 'chaos_decoy_service',
            methodname: 'execute'
        };

        const items: BatchServiceItem[] = [
            { ...validItem, serviceName: 'healthy_before_1' },
            { ...validItem, serviceName: 'healthy_before_2' },
            chaosItem,
            { ...validItem, serviceName: 'healthy_after_1' },
            { ...validItem, serviceName: 'healthy_after_2' }
        ];

        const result = await extractBatchSignatures(items, MOCK_MOODLE);

        // 1. All healthy services extracted successfully
        expect(result.signatures.has('healthy_before_1')).toBe(true);
        expect(result.signatures.has('healthy_before_2')).toBe(true);
        expect(result.signatures.has('healthy_after_1')).toBe(true);
        expect(result.signatures.has('healthy_after_2')).toBe(true);

        // 2. Crashing decoy is classified as error with diagnostic
        expect(result.errors.has('chaos_decoy_killer')).toBe(true);
        const failure = result.errors.get('chaos_decoy_killer');
        expect(failure?.message).toContain('CHAOS INJECTION');
        expect(failure?.code).toBe('INTROSPECTION_FAILED');

        // 3. Zero uncompleted items remain
        expect(result.uncompleted.length).toBe(0);
    });

    it('ignores output lines that are not results, such as JSON printed by a service before it dies', async () => {
        const items: BatchServiceItem[] = [
            {
                serviceName: 'json_dying_service',
                classFile: 'mod/sample/classes/external/json_dying_service.php',
                classname: 'json_dying_service',
                methodname: 'execute'
            },
            {
                serviceName: 'healthy_after',
                classFile: 'mod/sample/classes/external/sample_service_with_exporter.php',
                classname: 'mod_sample\\external\\sample_service_with_exporter',
                methodname: 'get_items'
            }
        ];

        const result = await extractBatchSignatures(items, MOCK_MOODLE);

        expect([...result.signatures.keys()]).toEqual(['healthy_after']);
        expect([...result.errors.keys()]).toEqual(['json_dying_service']);
        expect(result.errors.get('json_dying_service')?.code).toBe('INTROSPECTION_FAILED');
    });

    it('does not take JSON printed by a dying service as its signature in the isolated retry', async () => {
        const items: BatchServiceItem[] = [{
            serviceName: 'json_answer_service',
            classFile: 'mod/sample/classes/external/json_answer_service.php',
            classname: 'json_answer_service',
            methodname: 'execute'
        }];

        const result = await extractBatchSignatures(items, MOCK_MOODLE);

        expect(result.signatures.has('json_answer_service')).toBe(false);
        expect(result.errors.get('json_answer_service')?.message).toContain('{"success":true}');
    });

    it('retries in isolation the service a crash is blamed on, since another service may have caused it', async () => {
        const items: BatchServiceItem[] = [
            { serviceName: 'local_x_a', classFile: 'local/x/classes/external/a.php', classname: 'local_x\\external\\a', methodname: 'execute' },
            { serviceName: 'local_x_b', classFile: 'local/x/locallib.php', classname: 'local_x_helper', methodname: 'b' }
        ];

        const result = await extractBatchSignatures(items, MOCK_MOODLE);

        expect(result.errors.get('local_x_b')).toBeUndefined();
        expect(result.signatures.get('local_x_b')?.returns).toMatchObject({ kind: 'value', type: 'text' });
    });

});
