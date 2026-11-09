import * as childProcess from 'child_process';
import {
    validatePhpRuntime,
    getPhpBinary,
    cleanupPhpRuntime,
    setPhpBinaryPath
} from '../../../src/webservice-extractor/adapter/php-runtime';

jest.mock('child_process', () => ({ execFile: jest.fn() }));

const execFile = childProcess.execFile as unknown as jest.Mock;

function answerPhpVersion(banner: string): void {
    execFile.mockImplementation((_binary: string, _args: string[], _opts: unknown, callback: (err: Error | null, stdout: string) => void) => {
        callback(null, banner);
    });
}

describe('Unit Test: php-runtime', () => {
    beforeEach(async () => {
        await cleanupPhpRuntime();
        setPhpBinaryPath(null);
        execFile.mockReset();
    });

    it('runs php -v once per extraction: the binary validated by the environment check is reused', async () => {
        answerPhpVersion('PHP 8.4.1 (cli) (built: Nov 19 2024)');

        expect((await validatePhpRuntime()).valid).toBe(true);
        expect(await getPhpBinary()).toBe('php');
        expect(execFile).toHaveBeenCalledTimes(1);
    });

    it('does not reuse a PHP that failed the version check', async () => {
        answerPhpVersion('PHP 7.4.3 (cli)');

        expect((await validatePhpRuntime()).valid).toBe(false);
        await expect(getPhpBinary()).rejects.toThrow(/Unsupported PHP version detected \(PHP 7\.4\)/);
        expect(execFile).toHaveBeenCalledTimes(2);
    });
});
