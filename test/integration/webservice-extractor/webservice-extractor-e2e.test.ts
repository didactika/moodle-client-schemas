import fs from 'fs';
import os from 'os';
import path from 'path';
import { extractWebservice } from '../../../src/webservice-extractor';
import { ObjectSchemaNode, ValueSchemaNode, ArraySchemaNode } from '../../../src/webservice-extractor/interfaces/signature.interfaces';

const MOCK_MOODLE_DIR = path.resolve(__dirname, '../../fixtures/mock_moodle');

describe('Integration E2E: extractWebservice (Live Pipeline with Mock Moodle Fixture)', () => {

    it('should scan services.php, resolve class, execute PHP adapter and return schemas in memory', async () => {
        const { schemas, errors } = await extractWebservice({
            moodlePath: MOCK_MOODLE_DIR,
            services: ['*']
        });

        expect(errors).toHaveLength(0);
        expect(schemas).toHaveLength(1);
        const service = schemas[0];
        expect(service.name).toBe('mod_sample_get_items');
        expect(service.description).toBe('Get sample items from fixture');

        const params = service.parameters as ObjectSchemaNode;
        const courseId = params.keys.courseid as ValueSchemaNode;
        expect(courseId.type).toBe('int');

        const returns = service.returns as ObjectSchemaNode;
        const itemsArray = returns.keys.items as ArraySchemaNode;
        const itemContent = itemsArray.content as ObjectSchemaNode;
        const idProp = itemContent.keys.id as ValueSchemaNode;
        expect(idProp.type).toBe('int');
        const titleProp = itemContent.keys.title as ValueSchemaNode;
        expect(titleProp.type).toBe('text');
        const warnings = returns.keys.warnings as ArraySchemaNode;
        expect(warnings.kind).toBe('array');
        expect(Object.keys((warnings.content as ObjectSchemaNode).keys)).toEqual(['item', 'itemid', 'warningcode', 'message']);
    });

    describe('with a plugin built against structure classes missing from the codebase', () => {
        // The plugin is planted in a private copy: the shared fixture is scanned concurrently by other Jest workers.
        let moodleCopy: string;

        beforeAll(() => {
            moodleCopy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stub_moodle_')), 'moodle');
            fs.cpSync(MOCK_MOODLE_DIR, moodleCopy, { recursive: true });
            const pluginDir = path.join(moodleCopy, 'mod/newapi');
            fs.mkdirSync(path.join(pluginDir, 'db'), { recursive: true });
            fs.mkdirSync(path.join(pluginDir, 'classes/external'), { recursive: true });
            fs.writeFileSync(path.join(pluginDir, 'db/services.php'), `<?php
$functions = [
    'mod_newapi_get_files' => [
        'classname'   => 'mod_newapi\\external\\get_files',
        'methodname'  => 'execute',
        'description' => 'Uses external_files, which this codebase does not ship',
        'type'        => 'read'
    ]
];
`);
            fs.writeFileSync(path.join(pluginDir, 'classes/external/get_files.php'), `<?php
namespace mod_newapi\\external;

use core_external\\external_api;
use core_external\\external_files;
use core_external\\external_function_parameters;
use core_external\\external_single_structure;
use core_external\\external_value;

class get_files extends external_api {
    public static function execute_parameters(): external_function_parameters {
        return new external_function_parameters(['id' => new external_value(PARAM_INT, 'Item id')]);
    }

    public static function execute_returns(): external_single_structure {
        return new external_single_structure(['files' => new external_files('Attached files')]);
    }
}
`);
        });

        afterAll(() => {
            fs.rmSync(path.dirname(moodleCopy), { recursive: true, force: true });
        });

        it('reports the plugin service as an error instead of a guessed schema', async () => {
            const { schemas, errors } = await extractWebservice({ moodlePath: moodleCopy, services: ['*'] });

            expect(schemas.map((s) => s.name)).toEqual(['mod_sample_get_items']);
            expect(errors).toHaveLength(1);
            expect(errors[0].serviceName).toBe('mod_newapi_get_files');
            expect(errors[0].code).toBe('INTROSPECTION_FAILED');
            expect(errors[0].message).toContain('synthetic stubs used: core_external\\external_files');
        });
    });

    describe('with the Moodle 5.1+ layout (web code under public/, lib/components.json at the root)', () => {
        let moodleRoot: string;

        beforeAll(() => {
            moodleRoot = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'public_moodle_')), 'moodle');
            const publicDir = path.join(moodleRoot, 'public');
            fs.cpSync(MOCK_MOODLE_DIR, publicDir, { recursive: true });
            fs.rmSync(path.join(publicDir, 'lib/components.json'));
            fs.writeFileSync(path.join(publicDir, 'version.php'), `<?php
defined('MOODLE_INTERNAL') || die();

$version  = 2025100600.00;
$release  = '5.1 (Build: 20251006)';
$branch   = '501';
$maturity = MATURITY_STABLE;
`);
            fs.mkdirSync(path.join(moodleRoot, 'lib'));
            fs.writeFileSync(path.join(moodleRoot, 'lib/components.json'), JSON.stringify({
                plugintypes: { mod: 'public/mod' },
                subsystems: { external: 'public/lib/external' }
            }));
        });

        afterAll(() => {
            fs.rmSync(path.dirname(moodleRoot), { recursive: true, force: true });
        });

        it('extracts every service when moodlePath is the root that contains public/', async () => {
            const { schemas, errors } = await extractWebservice({ moodlePath: moodleRoot, services: ['*'] });

            expect(errors).toEqual([]);
            expect(schemas.map((s) => s.name)).toEqual(['mod_sample_get_items']);
        });

        it('returns the same result when moodlePath is the public/ folder ($CFG->dirroot)', async () => {
            const fromRoot = await extractWebservice({ moodlePath: moodleRoot, services: ['*'] });
            const fromPublic = await extractWebservice({ moodlePath: path.join(moodleRoot, 'public'), services: ['*'] });

            expect(fromPublic).toEqual(fromRoot);
        });
    });

});
