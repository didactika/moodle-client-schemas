import { extractServices } from '../../../../src/webservice-extractor/extractor/service-extractor';
import { MoodleService } from '../../../../src/webservice-extractor/interfaces/service-extractor.interfaces';
import AstParser from '../../../../src/webservice-extractor/parser/ast-parser';

// Valid Fixtures
import formatStandardMoodle2 from '../../../fixtures/services/format-standard-moodle-2.json';
import formatStandardMoodle5 from '../../../fixtures/services/format-standard-moodle-5.json';
import formatValidNullable from '../../../fixtures/services/format-valid-nullable-fields.json';

// Corrupted / Invalid Fixtures
import corruptMissingClassname from '../../../fixtures/services/format-corrupt-missing-classname.json';
import corruptNotArray from '../../../fixtures/services/format-corrupt-not-array.json';
import corruptEntryNotArray from '../../../fixtures/services/format-corrupt-entry-not-array.json';

describe('Unit Test: service-extractor', () => {

    describe('Valid Cases (Happy Paths & Moodle Evolution)', () => {

        it('should extract services with legacy format (Moodle 2.x - 3.x with classpath and explicit methodname)', () => {
            const services: MoodleService[] = extractServices(formatStandardMoodle2).services;

            expect(services).toEqual([
                {
                    name: 'moodle_enrol_manual_enrol_users',
                    classname: 'moodle_enrol_manual_external',
                    methodname: 'manual_enrol_users',
                    classpath: 'enrol/manual/externallib.php',
                    description: 'Manual enrol users',
                    type: 'write'
                }
            ]);
        });

        it('should extract modern services (Moodle >= 4.0 with ::class and implicit "execute" methodname)', () => {
            const services: MoodleService[] = extractServices(formatStandardMoodle5).services;

            expect(services).toEqual([
                {
                    name: 'aiplacement_editor_generate_image',
                    classname: '\\aiplacement_editor\\external\\generate_image',
                    methodname: 'execute'
                },
                {
                    name: 'aiplacement_editor_generate_text',
                    classname: '\\aiplacement_editor\\external\\generate_text',
                    methodname: 'execute',
                }
            ]);
        });

        it('should accept null description, custom string type, and minimal service definitions', () => {
            const services: MoodleService[] = extractServices(formatValidNullable).services;

            expect(services).toEqual([
                {
                    name: 'core_course_get_contents',
                    classname: 'core_course_external',
                    methodname: 'execute',
                    type: 'custom_query_type',
                    description: null
                },
                {
                    name: 'core_minimal_service',
                    classname: 'core_minimal_external',
                    methodname: 'execute'
                }
            ]);
        });

        it('should extract custom explicit methodname when declared', () => {
            const customMethodAst = {
                kind: 'program',
                children: [
                    {
                        kind: 'expressionstatement',
                        expression: {
                            kind: 'assign',
                            left: { kind: 'variable', name: 'functions' },
                            right: {
                                kind: 'array',
                                items: [
                                    {
                                        kind: 'entry',
                                        key: { kind: 'string', value: 'custom_service_call' },
                                        value: {
                                            kind: 'array',
                                            items: [
                                                {
                                                    kind: 'entry',
                                                    key: { kind: 'string', value: 'classname' },
                                                    value: { kind: 'string', value: 'custom_external' }
                                                },
                                                {
                                                    kind: 'entry',
                                                    key: { kind: 'string', value: 'methodname' },
                                                    value: { kind: 'string', value: 'custom_fetch_data' }
                                                }
                                            ]
                                        }
                                    }
                                ]
                            }
                        }
                    }
                ]
            };

            const { services } = extractServices(customMethodAst);

            expect(services).toHaveLength(1);
            expect(services[0]).toEqual({
                name: 'custom_service_call',
                classname: 'custom_external',
                methodname: 'custom_fetch_data'
            });
        });

        it('should default methodname to "execute" when methodname is null, empty string, whitespace, or absent', () => {
            const methodnameVariationsAst = {
                kind: 'program',
                children: [
                    {
                        kind: 'expressionstatement',
                        expression: {
                            kind: 'assign',
                            left: { kind: 'variable', name: 'functions' },
                            right: {
                                kind: 'array',
                                items: [
                                    {
                                        kind: 'entry',
                                        key: { kind: 'string', value: 'svc_with_empty_method' },
                                        value: {
                                            kind: 'array',
                                            items: [
                                                {
                                                    kind: 'entry',
                                                    key: { kind: 'string', value: 'classname' },
                                                    value: { kind: 'string', value: 'core_external_1' }
                                                },
                                                {
                                                    kind: 'entry',
                                                    key: { kind: 'string', value: 'methodname' },
                                                    value: { kind: 'string', value: '' }
                                                }
                                            ]
                                        }
                                    },
                                    {
                                        kind: 'entry',
                                        key: { kind: 'string', value: 'svc_with_whitespace_method' },
                                        value: {
                                            kind: 'array',
                                            items: [
                                                {
                                                    kind: 'entry',
                                                    key: { kind: 'string', value: 'classname' },
                                                    value: { kind: 'string', value: 'core_external_2' }
                                                },
                                                {
                                                    kind: 'entry',
                                                    key: { kind: 'string', value: 'methodname' },
                                                    value: { kind: 'string', value: '   ' }
                                                }
                                            ]
                                        }
                                    },
                                    {
                                        kind: 'entry',
                                        key: { kind: 'string', value: 'svc_with_null_method' },
                                        value: {
                                            kind: 'array',
                                            items: [
                                                {
                                                    kind: 'entry',
                                                    key: { kind: 'string', value: 'classname' },
                                                    value: { kind: 'string', value: 'core_external_3' }
                                                },
                                                {
                                                    kind: 'entry',
                                                    key: { kind: 'string', value: 'methodname' },
                                                    value: { kind: 'nullkeyword', name: 'null' }
                                                }
                                            ]
                                        }
                                    }
                                ]
                            }
                        }
                    }
                ]
            };

            const { services } = extractServices(methodnameVariationsAst);

            expect(services).toHaveLength(3);
            expect(services[0].methodname).toBe('execute');
            expect(services[1].methodname).toBe('execute');
            expect(services[2].methodname).toBe('execute');
        });
    });

    describe('Corrupted / Invalid Cases & Resilience (Edge Cases)', () => {

        it('should report service entries that do not declare "classname" instead of discarding them', () => {
            expect(extractServices(corruptMissingClassname)).toEqual({
                services: [],
                unreadable: [{ name: 'invalid_service_missing_classname', reason: 'it declares no classname' }]
            });
        });

        it('should return no declarations if $functions is not an array', () => {
            expect(extractServices(corruptNotArray)).toEqual({ services: [], unreadable: [] });
        });

        it('should report entries whose definition is not an array literal instead of discarding them', () => {
            expect(extractServices(corruptEntryNotArray)).toEqual({
                services: [],
                unreadable: [{ name: 'corrupted_entry_service', reason: 'its definition is not an array literal' }]
            });
        });

        it('should keep valid services next to the reported entries of the same $functions array', () => {
            const mixedAst = {
                kind: 'program',
                children: [
                    {
                        kind: 'expressionstatement',
                        expression: {
                            kind: 'assign',
                            left: { kind: 'variable', name: 'functions' },
                            right: {
                                kind: 'array',
                                items: [
                                    // 1. Invalid entry: missing classname
                                    {
                                        kind: 'entry',
                                        key: { kind: 'string', value: 'invalid_entry_1' },
                                        value: {
                                            kind: 'array',
                                            items: [
                                                {
                                                    kind: 'entry',
                                                    key: { kind: 'string', value: 'type' },
                                                    value: { kind: 'string', value: 'read' }
                                                }
                                            ]
                                        }
                                    },
                                    // 2. Valid entry
                                    {
                                        kind: 'entry',
                                        key: { kind: 'string', value: 'valid_service' },
                                        value: {
                                            kind: 'array',
                                            items: [
                                                {
                                                    kind: 'entry',
                                                    key: { kind: 'string', value: 'classname' },
                                                    value: { kind: 'string', value: 'valid_external' }
                                                }
                                            ]
                                        }
                                    },
                                    // 3. Invalid entry: value is a string, not an array
                                    {
                                        kind: 'entry',
                                        key: { kind: 'string', value: 'invalid_entry_2' },
                                        value: { kind: 'string', value: 'not_an_array' }
                                    },
                                    // 4. Invalid entry: key is numeric
                                    {
                                        kind: 'entry',
                                        key: { kind: 'number', value: '0' },
                                        value: {
                                            kind: 'array',
                                            items: [
                                                {
                                                    kind: 'entry',
                                                    key: { kind: 'string', value: 'classname' },
                                                    value: { kind: 'string', value: 'numeric_key_external' }
                                                }
                                            ]
                                        }
                                    }
                                ]
                            }
                        }
                    }
                ]
            };

            // The entry with a numeric key has no service name, so there is nothing to report it by.
            expect(extractServices(mixedAst)).toEqual({
                services: [{ name: 'valid_service', classname: 'valid_external', methodname: 'execute' }],
                unreadable: [
                    { name: 'invalid_entry_1', reason: 'it declares no classname' },
                    { name: 'invalid_entry_2', reason: 'its definition is not an array literal' }
                ]
            });
        });

        it('should handle empty, null, or undefined AST structures safely', () => {
            const none = { services: [], unreadable: [] };
            expect(extractServices({})).toEqual(none);
            expect(extractServices({ kind: 'program', children: [] })).toEqual(none);
            expect(extractServices(null)).toEqual(none);
            expect(extractServices(undefined)).toEqual(none);
            expect(extractServices('not_an_object')).toEqual(none);
        });
    });

    describe('Declarations that only PHP can evaluate', () => {
        const parser = new AstParser();

        it('should report computed classnames and methodnames, class constants and definitions held in variables', () => {
            const ast = parser.parse(`<?php
$definition = ['classname' => 'local_a_external', 'methodname' => 'm'];
$functions = [
    'local_a_concat' => ['classname' => 'local_a' . '_external', 'methodname' => 'm'],
    'local_a_constant' => ['classname' => local_a_names::EXTERNAL, 'methodname' => 'm'],
    'local_a_method' => ['classname' => 'local_a_external', 'methodname' => 'get_' . 'items'],
    'local_a_literal' => ['classname' => 'local_a_external', 'methodname' => 'm'],
];
$functions['local_a_variable'] = $definition;`);

            expect(extractServices(ast)).toEqual({
                services: [{ name: 'local_a_literal', classname: 'local_a_external', methodname: 'm' }],
                unreadable: [
                    { name: 'local_a_concat', reason: 'its classname is not a string or ::class literal' },
                    { name: 'local_a_constant', reason: 'its classname is not a string or ::class literal' },
                    { name: 'local_a_method', reason: 'its methodname is not a string literal' },
                    { name: 'local_a_variable', reason: 'its definition is not an array literal' }
                ]
            });
        });

        it('should resolve ::class classnames imported with use, as PHP does', () => {
            const ast = parser.parse(`<?php
use local_a\\external\\get_thing;
use local_a\\external as ext;
$functions = [
    'local_a_get_thing' => ['classname' => get_thing::class],
    'local_a_alias' => ['classname' => ext\\other::class],
];`);

            expect(extractServices(ast).services.map((service) => service.classname)).toEqual([
                'local_a\\external\\get_thing',
                'local_a\\external\\other'
            ]);
        });
    });

});
