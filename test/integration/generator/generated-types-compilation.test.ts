import fs from 'fs';
import os from 'os';
import path from 'path';
import ts from 'typescript';
import { generateWebserviceFiles } from '../../../src/generator/generator-pipeline';
import { WebServiceSchema } from '../../../src/webservice-extractor/interfaces/schema-extractor.interfaces';

// One service per path depth: category/subcategory/action, category/action and action.
const SCHEMAS: WebServiceSchema[] = [
    {
        name: 'core_course_get_courses',
        description: 'Get courses',
        parameters: {
            kind: 'parameters',
            keys: {
                ids: { kind: 'array', required: 0, content: { kind: 'value', type: 'int', primitiveType: 'number' } }
            }
        },
        returns: {
            kind: 'array',
            content: {
                kind: 'object',
                keys: { id: { kind: 'value', type: 'int', primitiveType: 'number', required: 1 } }
            }
        }
    },
    { name: 'local_sync', parameters: null, returns: null },
    { name: 'ping', parameters: null, returns: null }
];

const CLIENT = `export type HttpMethod = 'GET' | 'POST';
export interface MoodleResponse<T> { data: T; status: number; }
`;

// The consumer imports the barrel the way a NodeNext project must: with an explicit .js extension.
const USAGE = `import type { CoreCourseGetCoursesParams, CoreCourseGetCoursesReturns, LocalSyncReturns, PingParams, GeneratedMoodleServices } from './moodle-types/index.js';

export const params: CoreCourseGetCoursesParams = { ids: [1] };
export const firstId = (courses: CoreCourseGetCoursesReturns): number | undefined => courses[0]?.id;
export type Sync = GeneratedMoodleServices['local_sync'];
export type Ping = [PingParams, LocalSyncReturns];
`;

interface ConsumerProject {
    label: string;
    packageJson: Record<string, string>;
    options: ts.CompilerOptions;
}

const PROJECTS: ConsumerProject[] = [
    {
        label: 'CommonJS (moduleResolution node)',
        packageJson: {},
        options: { module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10 }
    },
    {
        label: 'ESM (module NodeNext, "type": "module")',
        packageJson: { type: 'module' },
        options: { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext }
    },
    {
        label: 'bundler (moduleResolution bundler)',
        packageJson: { type: 'module' },
        options: { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler }
    }
];

function compile(root: string, options: ts.CompilerOptions): string[] {
    const program = ts.createProgram([path.join(root, 'src/usage.ts')], {
        ...options,
        target: ts.ScriptTarget.ES2022,
        strict: true,
        noEmit: true,
        skipLibCheck: false,
        types: []
    });
    return ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
}

describe('Integration Test: generated types compile in consumer projects', () => {
    let workDir: string;

    beforeAll(() => {
        workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'generated_types_'));
    });

    afterAll(() => {
        fs.rmSync(workDir, { recursive: true, force: true });
    });

    it.each(PROJECTS)('compiles without errors in a $label project', async ({ label, packageJson, options }) => {
        const root = path.join(workDir, label.replace(/\W+/g, '_'));
        fs.mkdirSync(path.join(root, 'src'), { recursive: true });
        fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'consumer', private: true, ...packageJson }));
        fs.writeFileSync(path.join(root, 'src/client.ts'), CLIENT);
        fs.writeFileSync(path.join(root, 'src/usage.ts'), USAGE);
        await generateWebserviceFiles(SCHEMAS, path.join(root, 'src/moodle-types'), { importSource: '../client.js' });

        expect(compile(root, options)).toEqual([]);
    });
});
