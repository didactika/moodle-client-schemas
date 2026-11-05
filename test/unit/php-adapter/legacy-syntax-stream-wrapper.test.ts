import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const execFileAsync = promisify(execFile);
const WRAPPER_SCRIPT = path.resolve(__dirname, '../../../src/php-adapter/bootstrap/legacy-syntax-stream-wrapper.php');
const LEGACY_SOURCE = '<?php\nfunction first_letter($word) { return $word{0}; }\nreturn [first_letter("moodle"), __FILE__, __DIR__];\n';

/**
 * Runs PHP code with the wrapper registered and returns its JSON output.
 */
async function runWithWrapper(body: string): Promise<unknown> {
  const phpCode = `
    require_once '${WRAPPER_SCRIPT}';
    \\Didactika\\MoodleClientSchemas\\Bootstrap\\LegacySyntaxStreamWrapper::register();
    ${body}
  `;
  const { stdout } = await execFileAsync('php', ['-r', phpCode]);
  return JSON.parse(stdout);
}

describe('LegacySyntaxStreamWrapper', () => {
  let tempDir: string;

  beforeEach(() => {
    // native: PHP reports the long form of Windows 8.3 short names (EDUARD~1 -> eduardo.estrada).
    tempDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'legacy_wrapper_test_')));
    fs.mkdirSync(path.join(tempDir, 'lib'));
    fs.writeFileSync(path.join(tempDir, 'lib/legacy.php'), LEGACY_SOURCE);
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('compiles an included file from its normalized source without writing it', async () => {
    const file = path.join(tempDir, 'lib', 'legacy.php');
    const before = fs.statSync(file).mtimeMs;

    const result = await runWithWrapper(`echo json_encode(require '${file}');`);

    expect(result).toEqual(['m', file, path.dirname(file)]);
    expect(fs.readFileSync(file, 'utf8')).toBe(LEGACY_SOURCE);
    expect(fs.statSync(file).mtimeMs).toBe(before);
    expect(fs.readdirSync(path.join(tempDir, 'lib'))).toEqual(['legacy.php']);
  });

  it('resolves includes through the include_path and loads require_once files once', async () => {
    const result = await runWithWrapper(`
      set_include_path('${tempDir}' . PATH_SEPARATOR . get_include_path());
      $first = require_once 'lib/legacy.php';
      $second = require_once 'lib/legacy.php';
      echo json_encode([$first[0], $first[1], $second]);
    `);

    expect(result).toEqual(['m', path.join(tempDir, 'lib', 'legacy.php'), true]);
  });

  it('serves the original bytes to every other read', async () => {
    const result = await runWithWrapper(`echo json_encode(file_get_contents('${path.join(tempDir, 'lib', 'legacy.php')}'));`);

    expect(result).toBe(LEGACY_SOURCE);
  });

  it('forwards every other filesystem operation to the native wrapper', async () => {
    const result = await runWithWrapper(`
      $dir = '${tempDir}/data/cache';
      $results = [];
      $results[] = mkdir($dir, 0777, true);
      $results[] = is_dir($dir);
      $results[] = file_put_contents($dir . '/a.txt', 'one', LOCK_EX);
      $handle = fopen($dir . '/a.txt', 'ab');
      $results[] = flock($handle, LOCK_EX) && fwrite($handle, 'two') && flock($handle, LOCK_UN);
      fclose($handle);
      $results[] = file_get_contents($dir . '/a.txt');
      $results[] = touch($dir . '/a.txt', 1700000000);
      clearstatcache();
      $results[] = filemtime($dir . '/a.txt');
      $results[] = rename($dir . '/a.txt', $dir . '/b.txt');
      $results[] = array_values(array_diff(scandir($dir), ['.', '..']));
      $results[] = file_exists($dir . '/a.txt');
      $results[] = unlink($dir . '/b.txt') && rmdir($dir) && rmdir(dirname($dir));
      $results[] = file_exists('${tempDir}/data');
      echo json_encode($results);
    `);

    expect(result).toEqual([true, true, 3, true, 'onetwo', true, 1700000000, true, ['b.txt'], false, true, false]);
  });
});
