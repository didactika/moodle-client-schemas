import fs from 'fs';
import os from 'os';
import path from 'path';
import { extractWebservice } from '../../../src/webservice-extractor';
import { WebServiceSchema } from '../../../src/webservice-extractor/interfaces/schema-extractor.interfaces';
import { WebServiceObjectSchema, WebServiceValueSchema, WebServiceArraySchema } from '../../../src/webservice-extractor/interfaces/signature.interfaces';

const MOCK_MOODLE_DIR = path.resolve(__dirname, '../../fixtures/mock_moodle');

/**
 * Copies the mock Moodle to a temporary folder as a Moodle 3.5, which declares its plugin types in
 * lib/classes/component.php instead of lib/components.json.
 */
function copyAsMoodle35(prefix: string): string {
    const moodleCopy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), prefix)), 'moodle');
    fs.cpSync(MOCK_MOODLE_DIR, moodleCopy, { recursive: true });
    fs.rmSync(path.join(moodleCopy, 'lib/components.json'));
    fs.writeFileSync(path.join(moodleCopy, 'version.php'), `<?php
defined('MOODLE_INTERNAL') || die();

$version  = 2018051700.00;
$release  = '3.5 (Build: 20180517)';
$branch   = '35';
$maturity = MATURITY_STABLE;
`);
    fs.mkdirSync(path.join(moodleCopy, 'lib/classes'));
    fs.copyFileSync(
        path.resolve(__dirname, '../../fixtures/component-resolver/component3.7.php'),
        path.join(moodleCopy, 'lib/classes/component.php')
    );
    return moodleCopy;
}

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
        expect(service.component).toBe('mod_sample');
        expect(service.description).toBe('Get sample items from fixture');

        const params = service.parameters as WebServiceObjectSchema;
        const courseId = params.keys.courseid as WebServiceValueSchema;
        expect(courseId.type).toBe('int');

        const returns = service.returns as WebServiceObjectSchema;
        const itemsArray = returns.keys.items as WebServiceArraySchema;
        const itemContent = itemsArray.content as WebServiceObjectSchema;
        const idProp = itemContent.keys.id as WebServiceValueSchema;
        expect(idProp.type).toBe('int');
        const titleProp = itemContent.keys.title as WebServiceValueSchema;
        expect(titleProp.type).toBe('text');
        const warnings = returns.keys.warnings as WebServiceArraySchema;
        expect(warnings.kind).toBe('array');
        expect(Object.keys((warnings.content as WebServiceObjectSchema).keys)).toEqual(['item', 'itemid', 'warningcode', 'message']);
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

    describe('with defaults that Moodle computes from the site configuration or the clock', () => {
        let moodleCopy: string;
        let runWindow: { start: number; end: number };
        let runs: Awaited<ReturnType<typeof extractWebservice>>[];

        const paramsOf = (run: Awaited<ReturnType<typeof extractWebservice>>) =>
            (run.schemas[0].parameters as WebServiceObjectSchema).keys as Record<string, WebServiceValueSchema>;

        beforeAll(async () => {
            moodleCopy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'defaults_moodle_')), 'moodle');
            fs.cpSync(MOCK_MOODLE_DIR, moodleCopy, { recursive: true });
            const pluginDir = path.join(moodleCopy, 'mod/defaults');
            fs.mkdirSync(path.join(pluginDir, 'db'), { recursive: true });
            fs.mkdirSync(path.join(pluginDir, 'classes/external'), { recursive: true });
            fs.writeFileSync(path.join(pluginDir, 'db/services.php'), `<?php
$functions = [
    'mod_defaults_create_item' => [
        'classname'   => 'mod_defaults\\external\\create_item',
        'methodname'  => 'execute',
        'description' => 'Defaults read from the site configuration and the clock, as core_course_create_courses does',
        'type'        => 'write'
    ]
];
`);
            fs.writeFileSync(path.join(pluginDir, 'classes/external/create_item.php'), `<?php
namespace mod_defaults\\external;

use core_external\\external_api;
use core_external\\external_function_parameters;
use core_external\\external_value;

class create_item extends external_api {
    public static function execute_parameters(): external_function_parameters {
        global $CFG;
        $courseconfig = get_config('moodlecourse');
        return new external_function_parameters([
            'format'    => new external_value(PARAM_PLUGIN, 'Course format', VALUE_DEFAULT, $courseconfig->format),
            'lang'      => new external_value(PARAM_SAFEDIR, 'Language', VALUE_DEFAULT, $CFG->lang),
            'timestart' => new external_value(PARAM_INT, 'Start time', VALUE_DEFAULT, time())
        ]);
    }

    public static function execute_returns(): external_value {
        return new external_value(PARAM_BOOL, 'Success');
    }
}
`);
            const start = Math.floor(Date.now() / 1000);
            runs = [
                await extractWebservice({ moodlePath: moodleCopy, services: ['mod_defaults_*'] }),
                await extractWebservice({ moodlePath: moodleCopy, services: ['mod_defaults_*'] })
            ];
            runWindow = { start, end: Math.ceil(Date.now() / 1000) };
        });

        afterAll(() => {
            fs.rmSync(path.dirname(moodleCopy), { recursive: true, force: true });
        });

        it('reports the simulated site: null for a plugin setting never saved, the simulated $CFG value otherwise', () => {
            expect(runs[0].errors).toEqual([]);
            expect(paramsOf(runs[0]).format.default).toBeNull();
            expect(paramsOf(runs[0]).lang.default).toBe('en');
        });

        it('differs between two extractions only in the default computed with time()', () => {
            for (const run of runs) {
                const params = paramsOf(run);
                expect(params.timestart.default).toBeGreaterThanOrEqual(runWindow.start);
                expect(params.timestart.default).toBeLessThanOrEqual(runWindow.end);
                delete params.timestart.default;
            }
            expect(runs[1]).toEqual(runs[0]);
        });
    });

    describe('with a Moodle < 4.0 codebase written in syntax that PHP 8 rejects', () => {
        let moodleCopy: string;

        /** Every file of the tree with its content and modification time. */
        const snapshot = (root: string): Record<string, string> => Object.fromEntries(
            (fs.readdirSync(root, { recursive: true }) as string[])
                .map((rel) => path.join(root, rel))
                .filter((file) => fs.statSync(file).isFile())
                .map((file) => [file, `${fs.statSync(file).mtimeMs}:${fs.readFileSync(file, 'base64')}`])
        );

        beforeAll(() => {
            moodleCopy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'legacy_moodle_')), 'moodle');
            fs.cpSync(MOCK_MOODLE_DIR, moodleCopy, { recursive: true });
            fs.writeFileSync(path.join(moodleCopy, 'version.php'), `<?php
defined('MOODLE_INTERNAL') || die();

$version  = 2020061500.00;
$release  = '3.9 (Build: 20200615)';
$branch   = '39';
$maturity = MATURITY_STABLE;
`);
            const pluginDir = path.join(moodleCopy, 'mod/legacy');
            fs.mkdirSync(path.join(pluginDir, 'db'), { recursive: true });
            fs.mkdirSync(path.join(pluginDir, 'classes/external'), { recursive: true });
            fs.writeFileSync(path.join(pluginDir, 'db/services.php'), `<?php
$functions = [
    'mod_legacy_get_initial' => [
        'classname'   => 'mod_legacy\\external\\get_initial',
        'methodname'  => 'execute',
        'description' => 'Uses a curly brace string offset, removed in PHP 8',
        'type'        => 'read'
    ],
    'mod_legacy_get_course' => [
        'classname'   => 'mod_legacy\\external\\get_record',
        'methodname'  => 'course',
        'description' => 'Returns built from course_record::properties()',
        'type'        => 'read'
    ],
    'mod_legacy_get_user' => [
        'classname'   => 'mod_legacy\\external\\get_record',
        'methodname'  => 'user',
        'description' => 'Returns built from user_record::properties()',
        'type'        => 'read'
    ]
];
`);
            // Same caching as core\\persistent::properties_definition() before Moodle 4.0. The fixture has
            // no Moodle class loader, so the service class requires this file.
            fs.writeFileSync(path.join(pluginDir, 'classes/record.php'), `<?php
namespace mod_legacy;

abstract class record {
    final public static function properties() {
        static $def = null;
        if ($def !== null) {
            return $def;
        }
        $def = static::define_properties();
        return $def;
    }

    abstract protected static function define_properties();
}

class course_record extends record {
    protected static function define_properties() {
        return ['fullname' => PARAM_TEXT];
    }
}

class user_record extends record {
    protected static function define_properties() {
        return ['username' => PARAM_USERNAME];
    }
}
`);
            fs.writeFileSync(path.join(pluginDir, 'classes/external/get_record.php'), `<?php
namespace mod_legacy\\external;

require_once(__DIR__ . '/../record.php');

use core_external\\external_api;
use core_external\\external_function_parameters;
use core_external\\external_single_structure;
use core_external\\external_value;

class get_record extends external_api {
    private static function structure(array $properties): external_single_structure {
        $keys = [];
        foreach ($properties as $name => $type) {
            $keys[$name] = new external_value($type, $name);
        }
        return new external_single_structure($keys);
    }

    public static function course_parameters(): external_function_parameters {
        return new external_function_parameters([]);
    }

    public static function course_returns(): external_single_structure {
        return self::structure(\\mod_legacy\\course_record::properties());
    }

    public static function user_parameters(): external_function_parameters {
        return new external_function_parameters([]);
    }

    public static function user_returns(): external_single_structure {
        return self::structure(\\mod_legacy\\user_record::properties());
    }
}
`);
            fs.writeFileSync(path.join(pluginDir, 'classes/external/get_initial.php'), `<?php
namespace mod_legacy\\external;

use core_external\\external_api;
use core_external\\external_function_parameters;
use core_external\\external_value;

class get_initial extends external_api {
    public static function execute_parameters(): external_function_parameters {
        $word = 'moodle';
        return new external_function_parameters([
            'initial' => new external_value(PARAM_ALPHA, 'First letter', VALUE_DEFAULT, $word{0})
        ]);
    }

    public static function execute_returns(): external_value {
        return new external_value(PARAM_BOOL, 'Success');
    }
}
`);
        });

        afterAll(() => {
            fs.rmSync(path.dirname(moodleCopy), { recursive: true, force: true });
        });

        it('extracts the services while leaving every file of the codebase untouched', async () => {
            const before = snapshot(moodleCopy);

            const { schemas, errors } = await extractWebservice({ moodlePath: moodleCopy, services: ['*'] });

            expect(errors).toEqual([]);
            expect(schemas.map((s) => s.name).sort()).toEqual([
                'mod_legacy_get_course', 'mod_legacy_get_initial', 'mod_legacy_get_user', 'mod_sample_get_items'
            ]);
            const legacy = schemas.find((s) => s.name === 'mod_legacy_get_initial') as WebServiceSchema;
            expect(((legacy.parameters as WebServiceObjectSchema).keys.initial as WebServiceValueSchema).default).toBe('m');
            expect(snapshot(moodleCopy)).toEqual(before);
        });

        it('gives each subclass its own copy of a static cache in an inherited method, as PHP < 8.1 did', async () => {
            const { schemas } = await extractWebservice({ moodlePath: moodleCopy, services: ['mod_legacy_get_course', 'mod_legacy_get_user'] });
            const returnKeys = (name: string) =>
                Object.keys(((schemas.find((s) => s.name === name) as WebServiceSchema).returns as WebServiceObjectSchema).keys);

            expect(returnKeys('mod_legacy_get_course')).toEqual(['fullname']);
            expect(returnKeys('mod_legacy_get_user')).toEqual(['username']);
        });
    });

    describe('with a Moodle < 3.8 subplugin type declared in db/subplugins.php', () => {
        let moodleCopy: string;

        beforeAll(() => {
            moodleCopy = copyAsMoodle35('subplugins_moodle_');
            fs.writeFileSync(path.join(moodleCopy, 'mod/sample/db/subplugins.php'), `<?php
$subplugins = array('samplesource' => 'mod/sample/source');
`);
            const subpluginDir = path.join(moodleCopy, 'mod/sample/source/remote');
            fs.mkdirSync(path.join(subpluginDir, 'db'), { recursive: true });
            fs.mkdirSync(path.join(subpluginDir, 'classes/external'), { recursive: true });
            fs.writeFileSync(path.join(subpluginDir, 'db/services.php'), `<?php
$functions = array(
    'samplesource_remote_get_status' => array(
        'classname'   => 'samplesource_remote\\external\\get_status',
        'description' => 'Namespaced class of a subplugin',
        'type'        => 'read'
    ),
    'samplesource_remote_get_label' => array(
        'classname'   => 'samplesource_remote_external',
        'methodname'  => 'get_label',
        'description' => 'Class in the externallib.php of a subplugin',
        'type'        => 'read'
    )
);
`);
            fs.writeFileSync(path.join(subpluginDir, 'classes/external/get_status.php'), `<?php
namespace samplesource_remote\\external;

use core_external\\external_api;
use core_external\\external_function_parameters;
use core_external\\external_value;

class get_status extends external_api {
    public static function execute_parameters(): external_function_parameters {
        return new external_function_parameters([]);
    }

    public static function execute_returns(): external_value {
        return new external_value(PARAM_BOOL, 'Online');
    }
}
`);
            fs.writeFileSync(path.join(subpluginDir, 'externallib.php'), `<?php
class samplesource_remote_external extends \\core_external\\external_api {
    public static function get_label_parameters() {
        return new \\core_external\\external_function_parameters([]);
    }

    public static function get_label_returns() {
        return new \\core_external\\external_value(PARAM_TEXT, 'Label');
    }
}
`);
        });

        afterAll(() => {
            fs.rmSync(path.dirname(moodleCopy), { recursive: true, force: true });
        });

        it('resolves the classes of the subplugin like Moodle does', async () => {
            const { schemas, errors } = await extractWebservice({ moodlePath: moodleCopy, services: ['*'] });

            expect(errors).toEqual([]);
            expect(schemas.map((s) => s.name).sort()).toEqual([
                'mod_sample_get_items', 'samplesource_remote_get_label', 'samplesource_remote_get_status'
            ]);
            expect(schemas.find((s) => s.name === 'samplesource_remote_get_label')?.component).toBe('samplesource_remote');
        });
    });

    describe('with a service class that only the Moodle autoloader finds', () => {
        let moodleCopy: string;

        beforeAll(() => {
            moodleCopy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'autoloaded_moodle_')), 'moodle');
            fs.cpSync(MOCK_MOODLE_DIR, moodleCopy, { recursive: true });
            const localDir = path.join(moodleCopy, 'local/x');
            fs.mkdirSync(path.join(localDir, 'db'), { recursive: true });
            // No classpath: the class name points at local/x_extra, but the class lives in the
            // externallib.php of local_x, where the Moodle 2.x autoloader of the codebase finds it.
            fs.writeFileSync(path.join(localDir, 'db/services.php'), `<?php
$functions = array(
    'local_x_get_label' => array(
        'classname'   => 'local_x_extra_external',
        'methodname'  => 'get_label',
        'description' => 'Class outside the path its name suggests',
        'type'        => 'read'
    )
);
`);
            fs.writeFileSync(path.join(localDir, 'externallib.php'), `<?php
class local_x_extra_external extends \\core_external\\external_api {
    public static function get_label_parameters() {
        return new \\core_external\\external_function_parameters([]);
    }

    public static function get_label_returns() {
        return new \\core_external\\external_value(PARAM_TEXT, 'Label');
    }
}
`);
        });

        afterAll(() => {
            fs.rmSync(path.dirname(moodleCopy), { recursive: true, force: true });
        });

        it('loads the class through the Moodle autoloader when the resolved file does not exist', async () => {
            const { schemas, errors } = await extractWebservice({ moodlePath: moodleCopy, services: ['local_x_get_label'] });

            expect(errors).toEqual([]);
            expect(schemas.map((s) => s.name)).toEqual(['local_x_get_label']);
            expect(schemas[0].returns).toMatchObject({ kind: 'value', type: 'text' });
        });
    });

    describe('with a service class listed in db/renamedclasses.php', () => {
        let moodleCopy: string;

        beforeAll(() => {
            moodleCopy = copyAsMoodle35('renamed_moodle_');
            // core_component calls debugging() from lib/weblib.php before aliasing a renamed class.
            fs.writeFileSync(path.join(moodleCopy, 'lib/weblib.php'), `<?php
function debugging($message = '', $level = 0, $backtrace = null) {
    return false;
}
`);
            const localDir = path.join(moodleCopy, 'local/renamed');
            fs.mkdirSync(path.join(localDir, 'db'), { recursive: true });
            fs.mkdirSync(path.join(localDir, 'classes/external'), { recursive: true });
            fs.writeFileSync(path.join(localDir, 'db/services.php'), `<?php
$functions = array(
    'local_renamed_get_label' => array(
        'classname'   => 'local_renamed\\external\\old_get_label',
        'description' => 'Service still declared with the old class name',
        'type'        => 'read'
    )
);
`);
            fs.writeFileSync(path.join(localDir, 'db/renamedclasses.php'), `<?php
$renamedclasses = array(
    'local_renamed\\external\\old_get_label' => 'local_renamed\\external\\get_label',
);
`);
            fs.writeFileSync(path.join(localDir, 'classes/external/get_label.php'), `<?php
namespace local_renamed\\external;

class get_label extends \\core_external\\external_api {
    public static function execute_parameters() {
        return new \\core_external\\external_function_parameters([]);
    }

    public static function execute_returns() {
        return new \\core_external\\external_value(PARAM_TEXT, 'Label');
    }
}
`);
        });

        afterAll(() => {
            fs.rmSync(path.dirname(moodleCopy), { recursive: true, force: true });
        });

        it('loads the class through its new name, as the Moodle autoloader does', async () => {
            const { schemas, errors } = await extractWebservice({ moodlePath: moodleCopy, services: ['local_renamed_get_label'] });

            expect(errors).toEqual([]);
            expect(schemas[0].returns).toMatchObject({ kind: 'value', type: 'text' });
        });
    });

    describe('with Moodle < 3.8 local and theme plugins, whose types are added outside the plugin types array', () => {
        let moodleCopy: string;

        beforeAll(() => {
            moodleCopy = copyAsMoodle35('local_theme_moodle_');
            const localDir = path.join(moodleCopy, 'local/sample');
            fs.mkdirSync(path.join(localDir, 'db'), { recursive: true });
            fs.writeFileSync(path.join(localDir, 'db/services.php'), `<?php
$functions = array(
    'local_sample_get_label' => array(
        'classname'   => 'local_sample_external',
        'methodname'  => 'get_label',
        'description' => 'Class in the externallib.php of a local plugin',
        'type'        => 'read'
    )
);
`);
            fs.writeFileSync(path.join(localDir, 'externallib.php'), `<?php
class local_sample_external extends \\core_external\\external_api {
    public static function get_label_parameters() {
        return new \\core_external\\external_function_parameters([]);
    }

    public static function get_label_returns() {
        return new \\core_external\\external_value(PARAM_TEXT, 'Label');
    }
}
`);
            const themeDir = path.join(moodleCopy, 'theme/sample');
            fs.mkdirSync(path.join(themeDir, 'db'), { recursive: true });
            fs.mkdirSync(path.join(themeDir, 'classes/external'), { recursive: true });
            fs.writeFileSync(path.join(themeDir, 'db/services.php'), `<?php
$functions = array(
    'theme_sample_get_colour' => array(
        'classname'   => 'theme_sample\\external\\get_colour',
        'description' => 'Namespaced class of a theme',
        'type'        => 'read'
    )
);
`);
            fs.writeFileSync(path.join(themeDir, 'classes/external/get_colour.php'), `<?php
namespace theme_sample\\external;

use core_external\\external_api;
use core_external\\external_function_parameters;
use core_external\\external_value;

class get_colour extends external_api {
    public static function execute_parameters(): external_function_parameters {
        return new external_function_parameters([]);
    }

    public static function execute_returns(): external_value {
        return new external_value(PARAM_TEXT, 'Colour');
    }
}
`);
        });

        afterAll(() => {
            fs.rmSync(path.dirname(moodleCopy), { recursive: true, force: true });
        });

        it('resolves their classes like Moodle does', async () => {
            const { schemas, errors } = await extractWebservice({ moodlePath: moodleCopy, services: ['*'] });

            expect(errors).toEqual([]);
            expect(schemas.map((s) => s.name).sort()).toEqual([
                'local_sample_get_label', 'mod_sample_get_items', 'theme_sample_get_colour'
            ]);
            expect(Object.fromEntries(schemas.map((s) => [s.name, s.component]))).toEqual({
                local_sample_get_label: 'local_sample',
                mod_sample_get_items: 'mod_sample',
                theme_sample_get_colour: 'theme_sample'
            });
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
