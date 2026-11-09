import fs from 'fs';
import os from 'os';
import path from 'path';
import { extractWebservice } from '../../../src/webservice-extractor';
import * as PhpRuntime from '../../../src/webservice-extractor/adapter/php-runtime';
import * as Scanner from '../../../src/webservice-extractor/scanner/scanner';
import * as AstManager from '../../../src/webservice-extractor/cache/ast-manager';
import * as ServiceExtractor from '../../../src/webservice-extractor/extractor/service-extractor';
import * as ClassResolver from '../../../src/webservice-extractor/resolver/class-resolver';
import * as BatchExtractor from '../../../src/webservice-extractor/adapter/batch-signature-extractor';
import * as ExtractionRuntime from '../../../src/webservice-extractor/adapter/extraction-runtime';
import {
    BatchServiceItem,
    BatchProgressListener,
    ExtractionFailure
} from '../../../src/webservice-extractor/interfaces/batch.interfaces';

jest.mock('../../../src/webservice-extractor/adapter/php-runtime', () => {
    const original = jest.requireActual('../../../src/webservice-extractor/adapter/php-runtime');
    return {
        ...original,
        validatePhpRuntime: jest.fn()
    };
});
// Real implementation by default; individual tests make it fail once.
jest.mock('../../../src/webservice-extractor/adapter/extraction-runtime', () => {
    const original = jest.requireActual('../../../src/webservice-extractor/adapter/extraction-runtime');
    return {
        ...original,
        prepareExtractionRuntime: jest.fn(original.prepareExtractionRuntime)
    };
});
jest.mock('../../../src/webservice-extractor/scanner/scanner');
jest.mock('../../../src/webservice-extractor/cache/ast-manager');
jest.mock('../../../src/webservice-extractor/extractor/service-extractor');
jest.mock('../../../src/webservice-extractor/resolver/class-resolver');
jest.mock('../../../src/webservice-extractor/adapter/batch-signature-extractor');

/**
 * Stubs the batch extractor with a fixed outcome, reporting progress for every dispatched item.
 */
function mockBatchOutcome(
    signatures: Record<string, unknown> = {},
    errors: Record<string, ExtractionFailure> = {}
): void {
    (BatchExtractor.extractBatchSignatures as jest.Mock).mockImplementation(
        async (items: BatchServiceItem[], _moodlePath: string, _timeout: number, onProgress?: BatchProgressListener) => {
            items.forEach((item, index) => onProgress?.(index + 1, items.length, item.serviceName));
            return { signatures: new Map(Object.entries(signatures)), errors: new Map(Object.entries(errors)), uncompleted: [] };
        }
    );
}


describe('Unit Test: Environment Validations and Structured Error Reporting', () => {

    afterEach(() => {
        jest.clearAllMocks();
    });

    it('should report INVALID_MOODLE_PATH when path does not exist on disk', async () => {
        (PhpRuntime.validatePhpRuntime as jest.Mock).mockResolvedValue({ valid: true, binaryPath: 'php' });

        const nonExistentPath = path.resolve('./non_existent_folder_xyz_12345');
        const result = await extractWebservice({
            moodlePath: nonExistentPath
        });

        expect(result.schemas).toEqual([]);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0].code).toBe('INVALID_MOODLE_PATH');
        expect(result.errors[0].message).toContain('does not exist on disk');
        expect(result.errors[0].reason).toBe('NOT_FOUND');
    });

    it('should report PHP_NOT_FOUND when PHP CLI is missing and request installation in English', async () => {
        const moodlePath = path.resolve('./test/fixtures/mock_moodle');
        (PhpRuntime.validatePhpRuntime as jest.Mock).mockResolvedValue({
            valid: false,
            error: {
                code: 'PHP_NOT_FOUND',
                message: 'PHP CLI was not found on your system PATH. Please install PHP (>= 8.0) and ensure "php" is executable.'
            }
        });

        const result = await extractWebservice({ moodlePath });

        expect(result.schemas).toEqual([]);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0].code).toBe('PHP_NOT_FOUND');
        expect(result.errors[0].message).toContain('Please install PHP (>= 8.0)');
    });

    it('should report PHP_VERSION_UNSUPPORTED when PHP version is < 8.0 and request upgrade in English', async () => {
        const moodlePath = path.resolve('./test/fixtures/mock_moodle');
        (PhpRuntime.validatePhpRuntime as jest.Mock).mockResolvedValue({
            valid: false,
            error: {
                code: 'PHP_VERSION_UNSUPPORTED',
                message: 'Unsupported PHP version detected (PHP 7.2). Moodle schema extraction requires PHP 8.0 or higher. Please upgrade your PHP installation.'
            }
        });

        const result = await extractWebservice({ moodlePath });

        expect(result.schemas).toEqual([]);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0].code).toBe('PHP_VERSION_UNSUPPORTED');
        expect(result.errors[0].message).toContain('Moodle schema extraction requires PHP 8.0 or higher');
    });

    it('reports one environment error naming the searched paths when the PHP scripts of the package are missing', async () => {
        const realExistsSync = fs.existsSync;
        const existsSync = jest.spyOn(fs, 'existsSync')
            .mockImplementation((p) => !String(p).endsWith('cli-executor.php') && realExistsSync(p));
        (PhpRuntime.validatePhpRuntime as jest.Mock).mockResolvedValue({ valid: true, binaryPath: 'php' });

        try {
            const result = await extractWebservice({ moodlePath: path.resolve('./test/fixtures/mock_moodle') });

            expect(result.schemas).toEqual([]);
            expect(result.errors).toHaveLength(1);
            expect(result.errors[0].serviceName).toBeUndefined();
            expect(result.errors[0].code).toBe('INTROSPECTION_FAILED');
            expect(result.errors[0].message).toContain('The PHP scripts of the package were not found');
            expect(result.errors[0].message).toContain(path.join('php-adapter', 'batch-cli-executor.php'));
            expect(result.errors[0].message).toContain(path.join('php-adapter', 'cli-executor.php'));
            expect(Scanner.findFiles).not.toHaveBeenCalled();
        } finally {
            existsSync.mockRestore();
        }
    });

    describe('when moodlePath starts with ~ and HOME is not set, as in PowerShell and cmd', () => {
        const savedHome = process.env.HOME;
        const fixturesDir = path.resolve('./test/fixtures');

        beforeEach(() => {
            delete process.env.HOME;
            jest.spyOn(os, 'homedir').mockReturnValue(fixturesDir);
            (PhpRuntime.validatePhpRuntime as jest.Mock).mockResolvedValue({ valid: true, binaryPath: 'php' });
            (Scanner.findFiles as jest.Mock).mockResolvedValue([]);
        });

        afterEach(() => {
            process.env.HOME = savedHome;
            jest.restoreAllMocks();
        });

        it.each(['~/mock_moodle', ...(path.sep === '\\' ? ['~\\mock_moodle'] : [])])(
            'expands %s from the user home directory',
            async (moodlePath) => {
                const result = await extractWebservice({ moodlePath });

                expect(Scanner.findFiles).toHaveBeenCalledWith(path.join(fixturesDir, 'mock_moodle'), ['*/db/services.php']);
                expect(result.errors[0].message).toContain('no services.php files discovered');
            }
        );

        it('does not expand ~name, which is not the home directory of the current user', async () => {
            const result = await extractWebservice({ moodlePath: '~mock_moodle' });

            expect(result.errors[0].code).toBe('INVALID_MOODLE_PATH');
            expect(result.errors[0].message).toContain(path.resolve('~mock_moodle'));
        });
    });

    it('should report INVALID_MOODLE_PATH when directory contains no services.php', async () => {
        const moodlePath = path.resolve('./test/fixtures/mock_moodle');
        (PhpRuntime.validatePhpRuntime as jest.Mock).mockResolvedValue({ valid: true, binaryPath: 'php' });
        (Scanner.findFiles as jest.Mock).mockResolvedValue([]);

        const result = await extractWebservice({ moodlePath });

        expect(result.schemas).toEqual([]);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0].code).toBe('INVALID_MOODLE_PATH');
        expect(result.errors[0].message).toContain('no services.php files discovered');
        expect(result.errors[0].reason).toBe('NO_SERVICES');
    });

    it('should capture INTROSPECTION_FAILED error without throwing when single service execution fails', async () => {
        const moodlePath = path.resolve('./test/fixtures/mock_moodle');
        (PhpRuntime.validatePhpRuntime as jest.Mock).mockResolvedValue({ valid: true, binaryPath: 'php' });
        (Scanner.findFiles as jest.Mock).mockResolvedValue(['./test/fixtures/mock_moodle/mod/sample/db/services.php']);
        (AstManager.getAst as jest.Mock).mockResolvedValue({ type: 'Program' });

        const mockService = {
            name: 'broken_service',
            classname: 'broken_class',
            methodname: 'execute'
        };
        (ServiceExtractor.extractServices as jest.Mock).mockReturnValue({ services: [mockService], unreadable: [] });
        (ClassResolver.resolveClass as jest.Mock).mockResolvedValue('mod/sample/classes/external/broken.php');
        mockBatchOutcome({}, {
            broken_service: { code: 'INTROSPECTION_FAILED', message: 'Fatal error: Class undefined in PHP sandbox' }
        });

        const result = await extractWebservice({ moodlePath });

        expect(result.schemas).toEqual([]);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0].code).toBe('INTROSPECTION_FAILED');
        expect(result.errors[0].serviceName).toBe('broken_service');
        expect(result.errors[0].message).toContain('Class undefined in PHP sandbox');
    });

    describe('when the extraction runtime cannot be prepared (scratch directory in the system temp folder)', () => {
        const moodlePath = path.resolve('./test/fixtures/mock_moodle');

        beforeEach(() => {
            (PhpRuntime.validatePhpRuntime as jest.Mock).mockResolvedValue({ valid: true, binaryPath: 'php' });
            (Scanner.findFiles as jest.Mock).mockResolvedValue(['./test/fixtures/mock_moodle/mod/sample/db/services.php']);
            (AstManager.getAst as jest.Mock).mockResolvedValue({ type: 'Program' });
            (ServiceExtractor.extractServices as jest.Mock).mockReturnValue({ services: [
                { name: 'healthy_service', classname: 'healthy_class', methodname: 'execute' },
                { name: 'missing_service', classname: 'missing_class', methodname: 'execute' }
            ], unreadable: [] });
            (ClassResolver.resolveClass as jest.Mock).mockImplementation(async (service: { name: string }) =>
                service.name === 'missing_service' ? null : 'mod/sample/classes/external/healthy.php'
            );
        });

        it('should resolve with PERMISSION_DENIED instead of rejecting when the temp folder is not writable', async () => {
            (ExtractionRuntime.prepareExtractionRuntime as jest.Mock).mockRejectedValueOnce(
                Object.assign(new Error("EACCES: permission denied, mkdtemp '/tmp/moodle-client-schemas-XXXXXX'"), { code: 'EACCES' })
            );

            const result = await extractWebservice({ moodlePath });

            expect(result.schemas).toEqual([]);
            expect(BatchExtractor.extractBatchSignatures).not.toHaveBeenCalled();
            expect(result.errors.map((e) => [e.serviceName, e.code])).toEqual([
                ['missing_service', 'CLASS_NOT_FOUND'],
                [undefined, 'PERMISSION_DENIED']
            ]);
            expect(result.errors[1].message).toContain('Could not prepare the extraction runtime');
            expect(result.errors[1].message).toContain('mkdtemp');
        });

        it('should resolve with INTROSPECTION_FAILED for any other failure, such as a full disk', async () => {
            (ExtractionRuntime.prepareExtractionRuntime as jest.Mock).mockRejectedValueOnce(
                Object.assign(new Error("ENOSPC: no space left on device, mkdir '/tmp/moodle-client-schemas-XXXXXX/dataroot'"), { code: 'ENOSPC' })
            );

            const result = await extractWebservice({ moodlePath });

            expect(result.schemas).toEqual([]);
            const runtimeError = result.errors.find((e) => e.serviceName === undefined);
            expect(runtimeError?.code).toBe('INTROSPECTION_FAILED');
            expect(runtimeError?.message).toContain('no space left on device');
        });
    });

    it('should report the structured code of a batch failure without inspecting its message', async () => {
        const moodlePath = path.resolve('./test/fixtures/mock_moodle');
        (PhpRuntime.validatePhpRuntime as jest.Mock).mockResolvedValue({ valid: true, binaryPath: 'php' });
        (Scanner.findFiles as jest.Mock).mockResolvedValue(['./test/fixtures/mock_moodle/mod/sample/db/services.php']);
        (AstManager.getAst as jest.Mock).mockResolvedValue({ type: 'Program' });

        const mockService = {
            name: 'restricted_service',
            classname: 'restricted_class'
        };
        (ServiceExtractor.extractServices as jest.Mock).mockReturnValue({ services: [mockService], unreadable: [] });
        (ClassResolver.resolveClass as jest.Mock).mockResolvedValue('mod/sample/classes/external/restricted.php');
        mockBatchOutcome({}, {
            restricted_service: { code: 'PERMISSION_DENIED', message: 'Class file is not readable (permission denied): /some/file' }
        });

        const result = await extractWebservice({ moodlePath });

        expect(result.schemas).toEqual([]);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0].code).toBe('PERMISSION_DENIED');
        expect(result.errors[0].serviceName).toBe('restricted_service');
    });

    it('does not reclassify a failure whose message merely mentions a missing class', async () => {
        const moodlePath = path.resolve('./test/fixtures/mock_moodle');
        (PhpRuntime.validatePhpRuntime as jest.Mock).mockResolvedValue({ valid: true, binaryPath: 'php' });
        (Scanner.findFiles as jest.Mock).mockResolvedValue(['./test/fixtures/mock_moodle/mod/sample/db/services.php']);
        (AstManager.getAst as jest.Mock).mockResolvedValue({ type: 'Program' });
        (ServiceExtractor.extractServices as jest.Mock).mockReturnValue({ services: [{ name: 'svc', classname: 'svc_class' }], unreadable: [] });
        (ClassResolver.resolveClass as jest.Mock).mockResolvedValue('mod/sample/classes/external/svc.php');
        mockBatchOutcome({}, {
            svc: { code: 'INTROSPECTION_FAILED', message: "svc::execute_returns() threw: Class 'x' was not found in the Moodle codebase" }
        });

        const result = await extractWebservice({ moodlePath });

        expect(result.errors[0].code).toBe('INTROSPECTION_FAILED');
    });

    it('should classify PERMISSION_DENIED from the errno when class resolution cannot read the disk', async () => {
        const moodlePath = path.resolve('./test/fixtures/mock_moodle');
        (PhpRuntime.validatePhpRuntime as jest.Mock).mockResolvedValue({ valid: true, binaryPath: 'php' });
        (Scanner.findFiles as jest.Mock).mockResolvedValue(['./test/fixtures/mock_moodle/mod/sample/db/services.php']);
        (AstManager.getAst as jest.Mock).mockResolvedValue({ type: 'Program' });
        (ServiceExtractor.extractServices as jest.Mock).mockReturnValue({ services: [{ name: 'locked', classname: 'locked_class' }], unreadable: [] });
        (ClassResolver.resolveClass as jest.Mock).mockRejectedValue(
            Object.assign(new Error('scandir failed'), { code: 'EACCES' })
        );

        const result = await extractWebservice({ moodlePath });

        expect(result.errors).toHaveLength(1);
        expect(result.errors[0].code).toBe('PERMISSION_DENIED');
        expect(result.errors[0].message).toContain('scandir failed');
        const dispatched = (BatchExtractor.extractBatchSignatures as jest.Mock).mock.calls.flatMap((call) => call[0]);
        expect(dispatched).toEqual([]);
    });

    it('should report SERVICE_NOT_FOUND when requested service does not exist in repository', async () => {
        const moodlePath = path.resolve('./test/fixtures/mock_moodle');
        (PhpRuntime.validatePhpRuntime as jest.Mock).mockResolvedValue({ valid: true, binaryPath: 'php' });
        (Scanner.findFiles as jest.Mock).mockResolvedValue(['./test/fixtures/mock_moodle/mod/sample/db/services.php']);
        (AstManager.getAst as jest.Mock).mockResolvedValue({ type: 'Program' });

        const mockService = {
            name: 'mod_sample_get_items',
            classname: 'mod_sample_class'
        };
        (ServiceExtractor.extractServices as jest.Mock).mockReturnValue({ services: [mockService], unreadable: [] });

        const result = await extractWebservice({
            moodlePath,
            services: ['webservice_inventado']
        });

        expect(result.schemas).toEqual([]);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0].code).toBe('SERVICE_NOT_FOUND');
        expect(result.errors[0].serviceName).toBe('webservice_inventado');
        expect(result.errors[0].message).toContain('was not found in any declared db/services.php');
    });

    it('should detect when a parent directory containing a sub-Moodle was passed instead of direct root', async () => {
        const parentDir = path.resolve('./test/fixtures');
        (PhpRuntime.validatePhpRuntime as jest.Mock).mockResolvedValue({ valid: true, binaryPath: 'php' });

        const result = await extractWebservice({
            moodlePath: parentDir
        });

        expect(result.schemas).toEqual([]);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0].code).toBe('INVALID_MOODLE_PATH');
        expect(result.errors[0].message).toContain('is not a direct Moodle root');
        expect(result.errors[0].message).toContain('mock_moodle');
        expect(result.errors[0].reason).toBe('NOT_ROOT');
    });

    describe('when moodlePath is a folder named public', () => {
        let baseDir: string;

        beforeEach(() => {
            baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'public_path_'));
            fs.mkdirSync(path.join(baseDir, 'public'));
            fs.writeFileSync(path.join(baseDir, 'public/version.php'), "<?php\n$release = '5.1 (Build: 20251006)';\n");
            (PhpRuntime.validatePhpRuntime as jest.Mock).mockResolvedValue({ valid: true, binaryPath: 'php' });
            (Scanner.findFiles as jest.Mock).mockResolvedValue([]);
        });

        afterEach(() => {
            fs.rmSync(baseDir, { recursive: true, force: true });
        });

        it('extracts from the parent folder when it is a Moodle 5.1+ root (lib/components.json next to public/)', async () => {
            fs.mkdirSync(path.join(baseDir, 'lib'));
            fs.writeFileSync(path.join(baseDir, 'lib/components.json'), '{"plugintypes": {"mod": "public/mod"}}');

            await extractWebservice({ moodlePath: path.join(baseDir, 'public') });

            expect(Scanner.findFiles).toHaveBeenCalledWith(baseDir, ['*/db/services.php']);
        });

        it('keeps the folder itself when its parent is not a Moodle 5.1+ root', async () => {
            await extractWebservice({ moodlePath: path.join(baseDir, 'public') });

            expect(Scanner.findFiles).toHaveBeenCalledWith(path.join(baseDir, 'public'), ['*/db/services.php']);
        });

        it('keeps the folder itself when it has no version.php, even next to lib/components.json', async () => {
            fs.rmSync(path.join(baseDir, 'public/version.php'));
            fs.mkdirSync(path.join(baseDir, 'lib'));
            fs.writeFileSync(path.join(baseDir, 'lib/components.json'), '{"plugintypes": {"mod": "mod"}}');
            fs.writeFileSync(path.join(baseDir, 'version.php'), "<?php\n$release = '4.5 (Build: 20241007)';\n");

            const result = await extractWebservice({ moodlePath: path.join(baseDir, 'public') });

            expect(Scanner.findFiles).not.toHaveBeenCalled();
            expect(result.errors).toHaveLength(1);
            expect(result.errors[0].code).toBe('INVALID_MOODLE_PATH');
            expect(result.errors[0].message).toContain(path.join(baseDir, 'public'));
        });
    });

});
