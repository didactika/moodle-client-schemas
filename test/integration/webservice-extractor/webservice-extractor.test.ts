import path from 'path';
import { extractWebservice } from '../../../src/webservice-extractor';
import * as Scanner from '../../../src/webservice-extractor/scanner/scanner';
import * as AstManager from '../../../src/webservice-extractor/cache/ast-manager';
import * as ServiceExtractor from '../../../src/webservice-extractor/extractor/service-extractor';
import * as ClassResolver from '../../../src/webservice-extractor/resolver/class-resolver';
import * as BatchExtractor from '../../../src/webservice-extractor/adapter/batch-signature-extractor';
import {
    BatchServiceItem,
    BatchProgressListener,
    ExtractionFailure
} from '../../../src/webservice-extractor/interfaces/batch.interfaces';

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


describe('Integration Flow: extractWebservice (Functional Pipeline)', () => {

    afterEach(() => {
        jest.clearAllMocks();
    });

    it('should orchestrate sequential communication between all extractor modules and return schemas', async () => {
        const moodlePath = path.resolve('./test/fixtures/mock_moodle');

        (Scanner.findFiles as jest.Mock).mockResolvedValue([
            './test/fixtures/mock_moodle/mod/sample/db/services.php'
        ]);

        const mockServicesAst = { type: 'Program', body: [] };
        (AstManager.getAst as jest.Mock).mockResolvedValue(mockServicesAst);

        const mockService = {
            name: 'mod_sample_get_items',
            classname: 'test_fixtures\\external\\sample_service_with_exporter',
            type: 'read',
            methodname: 'get_items',
            description: 'Get sample items from fixture'
        };
        (ServiceExtractor.extractServices as jest.Mock).mockReturnValue({ services: [mockService], unreadable: [] });

        (ClassResolver.resolveClass as jest.Mock).mockResolvedValue(
            'mod/sample/classes/external/sample_service_with_exporter.php'
        );

        const mockSignature = {
            parameters: { keys: { courseid: { type: 'int' } } },
            returns: { keys: { items: { type: 'array' } } }
        };
        mockBatchOutcome({ mod_sample_get_items: mockSignature });

        const { schemas, errors } = await extractWebservice({
            moodlePath,
            services: ['*']
        });

        expect(Scanner.findFiles).toHaveBeenCalledWith(moodlePath, ['*/db/services.php']);
        expect(AstManager.getAst).toHaveBeenCalledWith('./test/fixtures/mock_moodle/mod/sample/db/services.php', moodlePath);
        expect(ServiceExtractor.extractServices).toHaveBeenCalledWith(mockServicesAst);
        expect(ClassResolver.resolveClass).toHaveBeenCalledWith(mockService, moodlePath);
        expect(BatchExtractor.extractBatchSignatures).toHaveBeenCalledWith(
            [{
                serviceName: 'mod_sample_get_items',
                classFile: 'mod/sample/classes/external/sample_service_with_exporter.php',
                classname: 'test_fixtures\\external\\sample_service_with_exporter',
                methodname: 'get_items'
            }],
            moodlePath,
            15000,
            undefined,
            { dataroot: expect.any(String), concurrency: 8 }
        );

        expect(errors).toHaveLength(0);
        expect(schemas).toEqual([
            {
                name: 'mod_sample_get_items',
                description: 'Get sample items from fixture',
                parameters: mockSignature.parameters,
                returns: mockSignature.returns
            }
        ]);
    });

    it('should handle unresolvable service classes by recording an error entry', async () => {
        const moodlePath = path.resolve('./test/fixtures/mock_moodle');

        (Scanner.findFiles as jest.Mock).mockResolvedValue(['./test/fixtures/mock_moodle/unknown/db/services.php']);
        (AstManager.getAst as jest.Mock).mockResolvedValue({ type: 'Program' });

        const unresolvableService = {
            name: 'unknown_service',
            classname: 'unknown_class'
        };
        (ServiceExtractor.extractServices as jest.Mock).mockReturnValue({ services: [unresolvableService], unreadable: [] });
        (ClassResolver.resolveClass as jest.Mock).mockResolvedValue(null);

        const { schemas, errors } = await extractWebservice({ moodlePath });

        const dispatched = (BatchExtractor.extractBatchSignatures as jest.Mock).mock.calls.flatMap((call) => call[0]);
        expect(dispatched).toEqual([]);
        expect(schemas).toHaveLength(0);
        expect(errors).toHaveLength(1);
        expect(errors[0].code).toBe('CLASS_NOT_FOUND');
        expect(errors[0].serviceName).toBe('unknown_service');
    });

    it('should invoke progress callback and console progress when progress option is enabled', async () => {
        const moodlePath = path.resolve('./test/fixtures/mock_moodle');

        (Scanner.findFiles as jest.Mock).mockResolvedValue([
            './test/fixtures/mock_moodle/mod/sample/db/services.php'
        ]);
        (AstManager.getAst as jest.Mock).mockResolvedValue({ type: 'Program', body: [] });
        (ServiceExtractor.extractServices as jest.Mock).mockReturnValue({ services: [{
            name: 'mod_sample_service',
            classname: 'test_fixtures\\sample',
            methodname: 'execute'
        }], unreadable: [] });
        (ClassResolver.resolveClass as jest.Mock).mockResolvedValue('sample.php');
        mockBatchOutcome({ mod_sample_service: { parameters: { keys: {} }, returns: { keys: {} } } });

        const progressUpdates: unknown[] = [];
        const resultWithCallback = await extractWebservice({
            moodlePath,
            progress: (p) => progressUpdates.push(p)
        });

        expect(resultWithCallback.schemas).toHaveLength(1);
        expect(progressUpdates.length).toBeGreaterThan(0);
        expect((progressUpdates[0] as { total: number }).total).toBe(1);

        const resultWithBool = await extractWebservice({
            moodlePath,
            progress: true
        });
        expect(resultWithBool.schemas).toHaveLength(1);
    });

});

