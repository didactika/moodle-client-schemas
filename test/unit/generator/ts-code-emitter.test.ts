import { emitWebserviceCode } from '../../../src/generator/emitter/ts-code-emitter';

describe('TypeScript Code Emitter', () => {
    it('should emit strongly typed params and returns in full PascalCase', () => {
        const schema = {
            name: 'core_course_get_courses',
            description: 'Return course details',
            parameters: {
                kind: 'object' as const,
                description: 'parameters',
                keys: {
                    options: {
                        kind: 'object' as const,
                        description: 'options',
                        required: 2, // optional
                        keys: {
                            ids: {
                                kind: 'array' as const,
                                description: 'List of course id',
                                required: 2,
                                content: {
                                    kind: 'value' as const,
                                    type: 'PARAM_INT',
                                    primitiveType: 'number' as const,
                                    description: 'Course id'
                                }
                            }
                        }
                    }
                }
            },
            returns: {
                kind: 'array' as const,
                description: 'list of courses',
                content: {
                    kind: 'object' as const,
                    description: 'course record',
                    keys: {
                        id: {
                            kind: 'value' as const,
                            type: 'PARAM_INT',
                            primitiveType: 'number' as const,
                            description: 'course id',
                            required: 1
                        },
                        fullname: {
                            kind: 'value' as const,
                            type: 'PARAM_TEXT',
                            primitiveType: 'string' as const,
                            description: 'full name',
                            required: 1
                        },
                        summary: {
                            kind: 'value' as const,
                            type: 'PARAM_RAW',
                            primitiveType: 'string' as const,
                            description: 'summary',
                            required: 2,
                            allownull: true
                        }
                    }
                }
            }
        };

        const code = emitWebserviceCode(schema);

        // Verify PascalCase
        expect(code).toContain('export interface CoreCourseGetCoursesParams');
        expect(code).toContain('export type CoreCourseGetCoursesReturns');

        // Verify aliases
        expect(code).toContain('export type CoreCourseGetCoursesReturn = CoreCourseGetCoursesReturns');
        expect(code).toContain('export type core_course_get_courses_returns = CoreCourseGetCoursesReturns');

        // Verify types and optionality
        expect(code).toContain('options?:');
        expect(code).toContain('ids?: number[]');
        expect(code).toContain('id: number;');
        expect(code).toContain('fullname: string;');
        expect(code).toContain('summary?: string | null;');

        // Verify JSDoc
        expect(code).toContain('* Return course details');
        expect(code).toContain('* List of course id');
    });

    it('should handle webservices with no parameters (e.g. core_webservice_get_site_info)', () => {
        const schema = {
            name: 'core_webservice_get_site_info',
            description: 'Return some site info',
            parameters: {
                kind: 'object' as const,
                description: '',
                keys: {}
            },
            returns: {
                kind: 'object' as const,
                description: 'site info',
                keys: {
                    sitename: {
                        kind: 'value' as const,
                        type: 'PARAM_RAW',
                        primitiveType: 'string' as const,
                        description: 'site name',
                        required: 1
                    },
                    username: {
                        kind: 'value' as const,
                        type: 'PARAM_RAW',
                        primitiveType: 'string' as const,
                        description: 'username',
                        required: 1
                    }
                }
            }
        };

        const code = emitWebserviceCode(schema);

        expect(code).toContain('export interface CoreWebserviceGetSiteInfoParams');
        expect(code).toContain('export interface CoreWebserviceGetSiteInfoReturns');
        expect(code).toContain('sitename: string;');
        expect(code).toContain('username: string;');
    });

    it('should quote keys that are not valid identifiers and escape comment terminators', () => {
        const code = emitWebserviceCode({
            name: 'local_x_run',
            description: 'Runs */ things',
            parameters: {
                kind: 'object',
                keys: {
                    'with-dash': { kind: 'value', type: 'text', primitiveType: 'string', required: 1, description: 'Path a/*/b */' },
                    '1': { kind: 'value', type: 'int', primitiveType: 'number', required: 1 },
                    plain: { kind: 'value', type: 'int', primitiveType: 'number', required: 0 }
                }
            },
            returns: null
        });
        expect(code).toContain('"with-dash": string;');
        expect(code).toContain('    1: number;');
        expect(code).toContain('    plain?: number;');
        expect(code).toContain('Runs *\\/ things');
        expect(code).not.toMatch(/\*\/ things/);
    });

    it('should emit a nullable alias for a nullable top-level object return', () => {
        const code = emitWebserviceCode({
            name: 'local_x_find',
            parameters: { kind: 'object', keys: {} },
            returns: {
                kind: 'object',
                allownull: true,
                keys: { id: { kind: 'value', type: 'int', primitiveType: 'number', required: 1 } }
            }
        });
        expect(code).toMatch(/export type LocalXFindReturns = \{[\s\S]*id: number;[\s\S]*\} \| null;/);
    });

    it('should infer the node shape from its fields when kind is omitted, as the schema types allow', () => {
        const code = emitWebserviceCode({
            name: 'local_x_list',
            parameters: { keys: { ids: { required: 1, content: { type: 'int' } } } },
            returns: { content: { keys: { name: { type: 'text', required: 1 } } } }
        } as never);
        expect(code).toContain('    ids: number[];');
        expect(code).toMatch(/export type LocalXListReturns = Array<\{\n {4}name: string;\n\}>;/);
    });

    it('should mark returned VALUE_DEFAULT values as always present, as Moodle fills in their default', () => {
        const code = emitWebserviceCode({
            name: 'local_x_status',
            parameters: { keys: { limit: { kind: 'value', type: 'int', required: 0, default: 10 } } },
            returns: {
                kind: 'object',
                keys: {
                    state: { kind: 'value', type: 'alpha', required: 0, default: 'ok' },
                    note: { kind: 'value', type: 'text', required: 2 },
                    extra: { kind: 'object', required: 0, keys: { id: { kind: 'value', type: 'int', required: 1 } } }
                }
            }
        } as never);
        expect(code).toContain('    limit?: number;');
        expect(code).toContain('    state: string;');
        expect(code).toContain('    note?: string;');
        expect(code).toContain('    extra?: {');
    });

    it('should map value types without primitiveType like the extractor does (localisedfloat is a string)', () => {
        const code = emitWebserviceCode({
            name: 'local_x_price',
            parameters: { keys: { amount: { kind: 'value', type: 'localisedfloat', required: 1 } } },
            returns: { kind: 'value', type: 'float' }
        } as never);
        expect(code).toContain('    amount: string;');
        expect(code).toContain('export type LocalXPriceReturns = number;');
    });
});
