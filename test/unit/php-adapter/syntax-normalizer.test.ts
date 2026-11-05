import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const execFileAsync = promisify(execFile);
const NORMALIZER_SCRIPT = path.resolve(__dirname, '../../../src/php-adapter/bootstrap/syntax-normalizer.php');

/**
 * Returns SyntaxNormalizer::normalizeSource() applied to a PHP source.
 */
async function normalize(source: string): Promise<string> {
  const phpCode = `
    require_once '${NORMALIZER_SCRIPT}';
    echo \\Didactika\\MoodleClientSchemas\\Bootstrap\\SyntaxNormalizer::normalizeSource(stream_get_contents(STDIN));
  `;
  const child = execFileAsync('php', ['-r', phpCode]);
  child.child.stdin?.end(source);
  const { stdout } = await child;
  return stdout;
}

describe('SyntaxNormalizer Unit Tests', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moodle_syntax_test_'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('should normalize legacy $var{0} syntax to $var[0]', async () => {
    const normalized = await normalize('<?php\n$email = "test@example.com";\nif ($email{0} === "t") { echo "ok"; }\n');

    expect(normalized).toContain('$email[0]');
    expect(normalized).not.toContain('$email{0}');
  });

  it('should rename legacy class object extends stdClass declarations', async () => {
    const normalized = await normalize('<?php\nclass object extends stdClass {}\n$obj = new stdClass();\n');

    expect(normalized).not.toContain('class object extends stdClass');
    expect(normalized).toContain('class moodle_deprecated_object extends stdClass');
  });

  it('should normalize get_level_name and get_context_name method signatures for PHP 8 compatibility', async () => {
    const normalized = await normalize(`<?php
abstract class context {
    public static function get_level_name() { return 'base'; }
    public function get_context_name() { return 'base'; }
}
class context_helper extends context {
    public static function get_level_name($contextlevel) { return 'level ' . $contextlevel; }
}
`);
    expect(normalized).toContain('function get_level_name($contextlevel = null)');
    expect(normalized).toContain('function get_context_name($withprefix = true, $short = false)');

    // Verify it compiles and executes without Fatal PHP Error in PHP 8
    const filePath = path.join(tempDir, 'accesslib.php');
    fs.writeFileSync(filePath, normalized, 'utf8');
    const { stdout } = await execFileAsync('php', ['-r', `require_once '${filePath}'; echo context_helper::get_level_name(50);`]);
    expect(stdout).toContain('level 50');
  });

  it('should never corrupt modern PHP string interpolation like "prefix_{$name}" or "gradingform_{$method}"', async () => {
    const normalized = await normalize(`<?php
$method = 'guide';
$name = 'test';
$prefix_ = 'moodle_';
$str1 = "gradingform_{$method}";
$str2 = "$prefix_{$name}";
$email = "test@example.com";
$first = $email{0};
`);
    expect(normalized).toContain('"gradingform_{$method}"');
    expect(normalized).toContain('"$prefix_{$name}"');
    expect(normalized).toContain('$email[0]');

    // Verify it passes PHP syntax lint without parse error
    const filePath = path.join(tempDir, 'lib.php');
    fs.writeFileSync(filePath, normalized, 'utf8');
    const { stdout } = await execFileAsync('php', ['-l', filePath]);
    expect(stdout).toContain('No syntax errors detected');
  });

  it('should return source without legacy constructs unchanged', async () => {
    const modern = '<?php\nnamespace core;\n\nclass sample {\n    public function first(string $value): string {\n        return "{$value}" . $value[0];\n    }\n}\n';

    expect(await normalize(modern)).toBe(modern);
  });

  it('should detect legacy (< 4.0) codebases from version.php', async () => {
    const legacy = path.join(tempDir, 'legacy');
    const modern = path.join(tempDir, 'modern');
    fs.mkdirSync(legacy);
    fs.mkdirSync(path.join(modern, 'public'), { recursive: true });
    fs.writeFileSync(path.join(legacy, 'version.php'), "<?php\n$version = 2020061500.00;\n$release = '3.9';\n");
    fs.writeFileSync(path.join(modern, 'public/version.php'), "<?php\n$version = 2025100600.00;\n$release = '5.1';\n");

    const phpCode = `
      require_once '${NORMALIZER_SCRIPT}';
      echo json_encode([
        \\Didactika\\MoodleClientSchemas\\Bootstrap\\SyntaxNormalizer::isLegacyMoodle('${legacy}'),
        \\Didactika\\MoodleClientSchemas\\Bootstrap\\SyntaxNormalizer::isLegacyMoodle('${modern}')
      ]);
    `;
    const { stdout } = await execFileAsync('php', ['-r', phpCode]);

    expect(JSON.parse(stdout)).toEqual([true, false]);
  });
});
