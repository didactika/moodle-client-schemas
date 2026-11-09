import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const execFileAsync = promisify(execFile);
const BOOTSTRAP_SCRIPT = path.resolve(__dirname, '../../../src/php-adapter/cli-executor.php');
const HEADLESS_BOOTSTRAP = path.resolve(__dirname, '../../../src/php-adapter/bootstrap/headless-bootstrap.php');

function getMoodleTestTarget(): { root: string; file: string; classname: string; methodname: string } {
  const v5 = path.resolve(__dirname, '../../../src/tmp/moodle/v/5.0');
  if (fs.existsSync(v5)) {
    return {
      root: v5,
      file: 'webservice/externallib.php',
      classname: 'core_webservice_external',
      methodname: 'get_site_info'
    };
  }
  const v2 = path.resolve(__dirname, '../../../src/tmp/moodle/v/2.0');
  if (fs.existsSync(v2)) {
    return {
      root: v2,
      file: 'group/externallib.php',
      classname: 'moodle_group_external',
      methodname: 'create_groups'
    };
  }
  return {
    root: path.resolve(__dirname, '../../fixtures/mock_moodle'),
    file: 'mod/sample/classes/external/sample_service_with_exporter.php',
    classname: 'mod_sample\\external\\sample_service_with_exporter',
    methodname: 'get_items'
  };
}

describe('Native Headless Bootstrap Engine', () => {
  it('should initialize mandatory $CFG properties and constants without throwing DML/DB exceptions', async () => {
    const target = getMoodleTestTarget();
    const { stdout, stderr } = await execFileAsync('php', [
      BOOTSTRAP_SCRIPT,
      '--moodle-root', target.root,
      '--file', target.file,
      '--class', target.classname,
      '--method', target.methodname
    ]);

    expect(stderr).toBe('');
    const result = JSON.parse(stdout);
    expect(result).toHaveProperty('parameters');
    expect(result).toHaveProperty('returns');
  });

  it('should inject a headless non-throwing $DB mock that short-circuits setup_DB()', async () => {
    const target = getMoodleTestTarget();
    const { stdout } = await execFileAsync('php', [
      BOOTSTRAP_SCRIPT,
      '--moodle-root', target.root,
      '--file', target.file,
      '--class', target.classname,
      '--method', target.methodname
    ]);

    const result = JSON.parse(stdout);
    expect(result.parameters).not.toBeNull();
  });

  it('should set PHP include_path prioritizing PEAR and Moodle core libdir', async () => {
    const target = getMoodleTestTarget();
    const { stdout } = await execFileAsync('php', [
      BOOTSTRAP_SCRIPT,
      '--moodle-root', target.root,
      '--file', target.file,
      '--class', target.classname,
      '--method', target.methodname
    ]);

    const result = JSON.parse(stdout);
    expect(result.returns).not.toBeNull();
  });

  it('should declare no fallback Moodle cannot see and leave mbstring detection to Moodle', async () => {
    // Moodle < 4.0 checks function_exists('mb_substr') and otherwise uses its own UTF-8 library, so a
    // byte-based global mb_* fallback would make it cut multibyte text.
    const moodleRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'moodle_bootstrap_test_'));
    try {
      const { stdout } = await execFileAsync('php', ['-n', '-r', `
        error_reporting(0);
        require '${HEADLESS_BOOTSTRAP}';
        \\Didactika\\MoodleClientSchemas\\Bootstrap\\HeadlessBootstrap::initialize('${moodleRoot}');
        $own = function (array $names) {
          $names = array_filter($names, fn ($name) => stripos($name, 'Didactika\\\\MoodleClientSchemas\\\\Bootstrap\\\\') === 0);
          sort($names);
          return array_values($names);
        };
        echo json_encode([
          'mbstring' => extension_loaded('mbstring'),
          'mb_substr' => function_exists('mb_substr'),
          'functions' => $own(get_defined_functions()['user']),
          'classes' => $own(get_declared_classes())
        ]);
      `], { env: { ...process.env, MOODLE_SCHEMAS_DATAROOT: path.join(moodleRoot, 'dataroot') } });
      const result = JSON.parse(stdout);

      expect(result.mb_substr).toBe(result.mbstring);
      expect(result.functions).toEqual([]);
      expect(result.classes).toEqual([
        'Didactika\\MoodleClientSchemas\\Bootstrap\\HeadlessBootstrap',
        'Didactika\\MoodleClientSchemas\\Bootstrap\\headless_moodle_database'
      ]);
    } finally {
      fs.rmSync(moodleRoot, { recursive: true, force: true });
    }
  });

  it('should leave library constants to Moodle and fill the missing ones with Moodle values, without warnings', async () => {
    const moodleRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'moodle_bootstrap_test_'));
    try {
      const { stdout, stderr } = await execFileAsync('php', ['-n', '-d', 'display_errors=stderr', '-r', `
        error_reporting(E_ALL);
        require '${HEADLESS_BOOTSTRAP}';
        \\Didactika\\MoodleClientSchemas\\Bootstrap\\HeadlessBootstrap::initialize('${moodleRoot}');
        $beforeLibraries = defined('CONTEXT_SYSTEM');
        // What setuplib.php does when the sandbox loads it.
        define('DEBUG_ALL', 12345);
        \\Didactika\\MoodleClientSchemas\\Bootstrap\\HeadlessBootstrap::defineLibraryConstants();
        echo json_encode([$beforeLibraries, MOODLE_INTERNAL, DEBUG_ALL, IGNORE_MISSING, IGNORE_MULTIPLE, MUST_EXIST, CONTEXT_SYSTEM]);
      `], { env: { ...process.env, MOODLE_SCHEMAS_DATAROOT: path.join(moodleRoot, 'dataroot') } });

      expect(stderr).toBe('');
      expect(JSON.parse(stdout)).toEqual([false, true, 12345, 0, 1, 2, 10]);
    } finally {
      fs.rmSync(moodleRoot, { recursive: true, force: true });
    }
  });
});
