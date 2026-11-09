import fs from 'fs';
import os from 'os';
import path from 'path';
import { extractBatchSignatures } from '../../../src/webservice-extractor/adapter/batch-signature-extractor';
import { setPhpBinaryPath } from '../../../src/webservice-extractor/adapter/php-runtime';
import { BatchServiceItem } from '../../../src/webservice-extractor/interfaces/batch.interfaces';

const SLOW_CLASS = `<?php
namespace local_slow\\external;

class probe {
    public static function slow_parameters() {
        if (getenv('MOODLE_SCHEMAS_DATAROOT') !== false && !file_exists(getenv('MOODLE_SCHEMAS_DATAROOT') . '/slow-once')) {
            touch(getenv('MOODLE_SCHEMAS_DATAROOT') . '/slow-once');
            sleep(3);
        }
        return (object)['keys' => []];
    }
    public static function slow_returns() {
        return null;
    }
    public static function fast_parameters() {
        return (object)['keys' => []];
    }
    public static function fast_returns() {
        return (object)['type' => 'int', 'desc' => 'Fast', 'required' => 1];
    }
}
`;

// Each method writes which runner script (and process) introspected it.
const RECORDER_CLASS = `<?php
namespace local_slow\\external;

class recorder {
    private static function record(string $method): void {
        $line = $method . ' ' . basename($_SERVER['SCRIPT_FILENAME']) . ' ' . getmypid() . "\\n";
        file_put_contents(getenv('MOODLE_SCHEMAS_DATAROOT') . '/runs.log', $line, FILE_APPEND);
    }
    public static function ok1_parameters() { self::record('ok1'); return (object)['keys' => []]; }
    public static function ok1_returns() { return null; }
    public static function dies_parameters() { self::record('dies'); die('crash'); }
    public static function dies_returns() { return null; }
    public static function ok2_parameters() { self::record('ok2'); return (object)['keys' => []]; }
    public static function ok2_returns() { return null; }
    public static function ok3_parameters() { self::record('ok3'); return (object)['keys' => []]; }
    public static function ok3_returns() { return null; }
}
`;

function item(serviceName: string, methodname: string): BatchServiceItem {
    return {
        serviceName,
        classFile: 'local/slow/classes/external/probe.php',
        classname: 'local_slow\\external\\probe',
        methodname
    };
}

describe('Integration Test: batch runner resilience', () => {
    let moodleRoot: string;
    let dataroot: string;

    beforeEach(() => {
        moodleRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'batch_resilience_'));
        dataroot = path.join(moodleRoot, '.dataroot');
        fs.mkdirSync(dataroot);
        fs.writeFileSync(path.join(moodleRoot, 'version.php'), "<?php\n$version = 2024100700.00;\n$release = '4.5';\n");
        const classDir = path.join(moodleRoot, 'local/slow/classes/external');
        fs.mkdirSync(classDir, { recursive: true });
        fs.writeFileSync(path.join(classDir, 'probe.php'), SLOW_CLASS);
    });

    afterEach(() => {
        setPhpBinaryPath(null);
        fs.rmSync(moodleRoot, { recursive: true, force: true });
    });

    it('times out only the stalled service and continues with the remaining ones in a new batch process', async () => {
        const result = await extractBatchSignatures(
            [item('stalled', 'slow'), item('after_stall_1', 'fast'), item('after_stall_2', 'fast')],
            moodleRoot,
            1000,
            undefined,
            { dataroot, concurrency: 2 }
        );

        expect(result.errors.get('stalled')?.message).toContain('Execution timed out after 1000 ms');
        expect(result.signatures.has('after_stall_1')).toBe(true);
        expect(result.signatures.has('after_stall_2')).toBe(true);
        expect(result.uncompleted).toEqual([]);
    }, 20000);

    it('does not count a slow Moodle boot against the timeout of the first service', async () => {
        // The sandbox loads lib/setuplib.php while it boots, before the first service.
        fs.mkdirSync(path.join(moodleRoot, 'lib'));
        fs.writeFileSync(path.join(moodleRoot, 'lib/setuplib.php'), '<?php\nusleep(4000000);\n');

        const result = await extractBatchSignatures([item('first', 'fast')], moodleRoot, 2500, undefined, { dataroot });

        expect(result.errors.get('first')).toBeUndefined();
        expect(result.signatures.has('first')).toBe(true);
    }, 20000);

    it('extracts the services after a crash in a new batch process and retries only the one it died on alone', async () => {
        fs.writeFileSync(path.join(moodleRoot, 'local/slow/classes/external/recorder.php'), RECORDER_CLASS);
        const recorded = (serviceName: string, methodname: string): BatchServiceItem => ({
            serviceName,
            classFile: 'local/slow/classes/external/recorder.php',
            classname: 'local_slow\\external\\recorder',
            methodname
        });

        const result = await extractBatchSignatures(
            [recorded('before', 'ok1'), recorded('crash', 'dies'), recorded('after_1', 'ok2'), recorded('after_2', 'ok3')],
            moodleRoot,
            15000,
            undefined,
            { dataroot }
        );

        const runs = fs.readFileSync(path.join(dataroot, 'runs.log'), 'utf-8').trim().split('\n').map((line) => line.split(' '));
        const runner = (method: string) => runs.filter(([name]) => name === method).map(([, script, pid]) => `${script}:${pid}`);
        expect(runner('ok2')).toHaveLength(1);
        expect(runner('ok2')[0]).toMatch(/^batch-cli-executor\.php:/);
        expect(runner('ok3')).toEqual(runner('ok2'));
        expect(runner('ok1')).not.toEqual(runner('ok2'));
        expect(runner('dies').map((run) => run.split(':')[0])).toEqual(['batch-cli-executor.php', 'cli-executor.php']);
        expect([...result.signatures.keys()].sort()).toEqual(['after_1', 'after_2', 'before']);
        expect(result.errors.get('crash')?.message).toContain('crash');
    }, 20000);

    it('reports a structured error instead of crashing when the PHP binary cannot be spawned', async () => {
        setPhpBinaryPath('/nonexistent/bin/php-missing');

        const result = await extractBatchSignatures([item('a', 'fast'), item('b', 'fast')], moodleRoot);

        expect(result.signatures.size).toBe(0);
        expect(result.errors.get('a')?.message).toContain('Failed to start PHP batch runner');
        expect(result.errors.get('b')?.message).toContain('Failed to start PHP batch runner');
    });
});
