import childProcess from 'child_process';
import {
    extractWebserviceSignature,
    buildCliArgs,
    parsePhpOutput
} from '../../../src/webservice-extractor/adapter/php-signature-extractor';
import {
    SignatureExtractionPayload,
    WebServiceValueSchema,
    WebServiceObjectSchema,
    WebServiceArraySchema
} from '../../../src/webservice-extractor/interfaces/signature.interfaces';

jest.mock('child_process');

import { setPhpBinaryPath } from '../../../src/webservice-extractor/adapter/php-runtime';

describe('Unit Test: PHP Signature Extractor Bridge (Phase 3)', () => {

    const validPayload: SignatureExtractionPayload = {
        moodlePath: '/var/www/moodle',
        classFile: 'user/classes/external.php',
        classname: 'core_user_external',
        methodname: 'get_users'
    };

    beforeEach(() => {
        setPhpBinaryPath('php');
    });

    afterEach(() => {
        jest.clearAllMocks();
    });

    describe('buildCliArgs', () => {

        it('should format CLI arguments array using discrete parameters without shell interpolation', () => {
            const args = buildCliArgs(validPayload);

            expect(args).toContain('--moodle-root');
            expect(args).toContain('/var/www/moodle');
            expect(args).toContain('--file');
            expect(args).toContain('user/classes/external.php');
            expect(args).toContain('--class');
            expect(args).toContain('core_user_external');
            expect(args).toContain('--method');
            expect(args).toContain('get_users');
        });

    });

    describe('parsePhpOutput', () => {

        it('should parse valid stdout JSON into WebserviceSignature object', () => {
            const sampleJson = JSON.stringify({
                parameters: {
                    kind: 'parameters',
                    keys: {
                        userid: { kind: 'value', type: 'int', required: 1 }
                    }
                },
                returns: {
                    kind: 'array',
                    content: { kind: 'value', type: 'text' }
                }
            });

            const result = parsePhpOutput(sampleJson);
            const userParam = result.parameters?.keys.userid as WebServiceValueSchema;
            expect(userParam.type).toBe('int');
            expect(userParam.primitiveType).toBe('number');
            expect(result.parameters?.kind).toBe('object');
            expect(result.returns?.kind).toBe('array');
            const returns = result.returns as WebServiceArraySchema;
            const returnContent = returns.content as WebServiceValueSchema;
            expect(returnContent.type).toBe('text');
            expect(returnContent.primitiveType).toBe('string');
        });

        it('should throw an error when stdout contains malformed non-JSON data', () => {
            expect(() => parsePhpOutput('Fatal error: unexpected token')).toThrow(
                /Failed to parse PHP adapter JSON output/
            );
        });

        it.each(['{"success":true}', '42', 'null', '[]'])('should throw for JSON that is not a signature: %s', (stdout) => {
            expect(() => parsePhpOutput(stdout)).toThrow(/Failed to parse PHP adapter JSON output/);
        });

    });

    describe('extractWebserviceSignature with Mocked execFile', () => {

        it('should return parsed WebserviceSignature when PHP runner exits with code 0 and valid JSON', async () => {
            const mockOutput = JSON.stringify({
                parameters: { keys: { courseid: { type: 'int' } } },
                returns: { keys: { status: { type: 'bool' } } }
            });

            (childProcess.execFile as unknown as jest.Mock).mockImplementation(
                (_cmd: string, _args: string[], _opts: unknown, callback: (err: Error | null, stdout: string, stderr: string) => void) => {
                    callback(null, mockOutput, '');
                }
            );

            const signature = await extractWebserviceSignature(validPayload);
            const courseParam = signature.parameters?.keys.courseid as WebServiceValueSchema;
            expect(courseParam.type).toBe('int');
            const returnsObj = signature.returns as WebServiceObjectSchema;
            const statusReturn = returnsObj.keys.status as WebServiceValueSchema;
            expect(statusReturn.type).toBe('bool');
        });

        it('should throw structured error message when PHP runner emits JSON error on stderr', async () => {
            const phpErrorPayload = JSON.stringify({
                success: false,
                code: 4,
                error: 'Call to undefined method sample::execute_parameters()',
                file: '/var/www/moodle/sample.php',
                line: 42
            });

            const mockError = new Error('Command failed') as Error & { code?: number; stderr?: string };
            mockError.code = 4;
            mockError.stderr = phpErrorPayload;

            (childProcess.execFile as unknown as jest.Mock).mockImplementation(
                (_cmd: string, _args: string[], _opts: unknown, callback: (err: Error | null, stdout: string, stderr: string) => void) => {
                    callback(mockError, '', phpErrorPayload);
                }
            );

            await expect(extractWebserviceSignature(validPayload)).rejects.toThrow(
                /PHP Signature Extraction failed: Call to undefined method/
            );
        });

        it('should throw generic error message when PHP runner emits non-JSON stderr', async () => {
            const mockError = new Error('Process killed') as Error & { code?: number; stderr?: string };
            mockError.code = 1;
            mockError.stderr = 'PHP binary died unexpectedly';

            (childProcess.execFile as unknown as jest.Mock).mockImplementation(
                (_cmd: string, _args: string[], _opts: unknown, callback: (err: Error | null, stdout: string, stderr: string) => void) => {
                    callback(mockError, '', mockError.stderr ?? '');
                }
            );

            await expect(extractWebserviceSignature(validPayload)).rejects.toThrow(
                /PHP Signature Extraction failed: PHP binary died unexpectedly/
            );
        });

        it('should report a timeout when execFile kills the process', async () => {
            const mockError = new Error('Command failed') as Error & { killed?: boolean; signal?: string; stderr?: string };
            mockError.killed = true;
            mockError.signal = 'SIGTERM';
            mockError.stderr = '';

            (childProcess.execFile as unknown as jest.Mock).mockImplementation(
                (_cmd: string, _args: string[], _opts: unknown, callback: (err: Error | null, stdout: string, stderr: string) => void) => {
                    callback(mockError, '', '');
                }
            );

            await expect(extractWebserviceSignature(validPayload, 2000)).rejects.toThrow(
                /PHP Signature Extraction failed: Execution timed out after 2000 ms/
            );
        });

        it('should carry the error code reported by the PHP adapter', async () => {
            const mockError = new Error('Command failed') as Error & { code?: number; stderr?: string };
            mockError.code = 2;
            mockError.stderr = JSON.stringify({ success: false, error: 'Class file is not readable (permission denied): /x.php', errorCode: 'PERMISSION_DENIED' });
            (childProcess.execFile as unknown as jest.Mock).mockImplementation(
                (_cmd: string, _args: string[], _opts: unknown, callback: (err: Error | null, stdout: string, stderr: string) => void) => {
                    callback(mockError, '', mockError.stderr ?? '');
                }
            );

            await expect(extractWebserviceSignature(validPayload)).rejects.toMatchObject({
                name: 'SignatureExtractionError',
                code: 'PERMISSION_DENIED'
            });
        });

        it('should map filesystem errnos and default unknown failures to INTROSPECTION_FAILED', async () => {
            const denied = Object.assign(new Error('spawn php EACCES'), { code: 'EACCES' });
            const unknown = Object.assign(new Error('Command failed'), { code: 255, stderr: "Class 'x' was not found" });
            (childProcess.execFile as unknown as jest.Mock)
                .mockImplementationOnce((_c: string, _a: string[], _o: unknown, cb: (e: Error) => void) => cb(denied))
                .mockImplementationOnce((_c: string, _a: string[], _o: unknown, cb: (e: Error, out: string, err: string) => void) => cb(unknown, '', unknown.stderr));

            await expect(extractWebserviceSignature(validPayload)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
            await expect(extractWebserviceSignature(validPayload)).rejects.toMatchObject({ code: 'INTROSPECTION_FAILED' });
        });

        it('should format file and line location when available in JSON error payload', async () => {
            const phpErrorPayload = JSON.stringify({
                success: false,
                code: 3,
                error: 'Cannot redeclare function sample()',
                file: '/var/www/moodle/lib/sample.php',
                line: 128
            });

            const mockError = new Error('Command failed') as Error & { code?: number; stderr?: string };
            mockError.code = 3;
            mockError.stderr = phpErrorPayload;

            (childProcess.execFile as unknown as jest.Mock).mockImplementation(
                (_cmd: string, _args: string[], _opts: unknown, callback: (err: Error | null, stdout: string, stderr: string) => void) => {
                    callback(mockError, '', phpErrorPayload);
                }
            );

            await expect(extractWebserviceSignature(validPayload)).rejects.toThrow(
                /PHP Signature Extraction failed: Cannot redeclare function sample\(\) in \/var\/www\/moodle\/lib\/sample\.php:128/
            );
        });

    });

});

