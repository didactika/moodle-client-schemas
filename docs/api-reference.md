# API Reference

Everything documented below is exported directly from the package root:

```ts
import {
    // Extraction
    extractWebservice,
    // Code generation
    generateWebserviceFiles,
    cleanPreviousWebserviceFiles,
    emitWebserviceCode,
    emitBarrelCode,
    hasRequiredParameters,
    resolveWebserviceFilePath,
    toFullPascalCase,
    // Utilities
    sanitizeDescription,
    resolvePrimitiveType,
    // Errors
    MoodleGeneratorError,
    formatError,
    mapExtractionErrorToGeneratorError,
} from "@didactika/moodle-client-schemas";

import type {
    ExtractWebserviceOptions,
    ExtractWebserviceResult,
    WebServiceSchema,
    WebServiceExtractionError,
    WebServiceErrorCode,
    WebServiceProgress,
    ProgressOption,
    WebServiceParametersSchema,
    WebServiceReturnSchema,
    WebServiceObjectSchema,
    WebServiceArraySchema,
    WebServiceValueSchema,
    WebServiceBaseSchema,
    WebServiceSchemaKind,
    PrimitiveType,
    GenerateWebserviceFilesOptions,
    BarrelEmitterOptions,
    GeneratedServiceMetadata,
    MoodleGeneratorErrorCode,
    MoodleGeneratorErrorOptions,
} from "@didactika/moodle-client-schemas";
```

Requirements: Node.js `>= 20` and the PHP CLI `>= 8.0` on the `PATH`. No database, web
server or installed Moodle site is needed: only the Moodle source code.

---

## Contents

- [`extractWebservice(options)`](#extractwebserviceoptions)
  - [`ExtractWebserviceOptions`](#extractwebserviceoptions-1)
  - [`ExtractWebserviceResult`](#extractwebserviceresult)
  - [Service filters](#service-filters)
  - [Progress reporting](#progress-reporting)
  - [How a service is extracted](#how-a-service-is-extracted)
- [Schema types](#schema-types)
  - [`WebServiceSchema`](#webserviceschema)
  - [Schema nodes](#schema-nodes)
  - [Field dictionary](#field-dictionary)
  - [Telling node kinds apart](#telling-node-kinds-apart)
- [Code generation](#code-generation)
  - [`generateWebserviceFiles(schemas, targetDir, options?)`](#generatewebservicefilesschemas-targetdir-options)
  - [What gets generated](#what-gets-generated)
  - [Using the generated types](#using-the-generated-types)
  - [Typed methods on your client (`augmentClient`)](#typed-methods-on-your-client-augmentclient)
  - [`cleanPreviousWebserviceFiles(dir, isRoot?)`](#cleanpreviouswebservicefilesdir-isroot)
  - [`emitWebserviceCode(schema)`](#emitwebservicecodeschema)
  - [`emitBarrelCode(services, options?)`](#emitbarrelcodeservices-options)
  - [`resolveWebserviceFilePath(name, component?)`](#resolvewebservicefilepathname-component)
  - [`toFullPascalCase(name)`](#tofullpascalcasename)
  - [`hasRequiredParameters(schema)`](#hasrequiredparametersschema)
- [Utilities](#utilities)
  - [`resolvePrimitiveType(type)`](#resolveprimitivetypetype)
  - [`sanitizeDescription(text)`](#sanitizedescriptiontext)
- [Errors](#errors)

---

## `extractWebservice(options)`

Scans a local Moodle codebase and returns the parameter and return schemas of its web
services.

```ts
function extractWebservice(options: ExtractWebserviceOptions): Promise<ExtractWebserviceResult>;
```

It **never rejects because of the codebase**. Every problem (invalid path, missing PHP,
unknown service, failed introspection, a temporary directory that cannot be created) is
reported as an entry of `result.errors`, and every
service that could be extracted is still returned in `result.schemas`. A single run can
therefore give you both schemas and errors.

```ts
const { schemas, errors } = await extractWebservice({
    moodlePath: "~/moodle",
    services: ["core_user_*"],
});
```

The Moodle directory is treated as read-only. Code of Moodle < 4.0 that PHP 8 rejects is
rewritten in memory as each file is loaded, never on disk. The only scratch data, a PHP
dataroot, lives in a private temporary directory that is removed when the call ends, so
concurrent calls do not interfere with each other.

The sandbox is not a security boundary: it has no database and no installed site, but the
PHP code of every plugin runs with the permissions of the current user, with access to the
disk and the network. Only extract from codebases whose plugins you trust.

### `ExtractWebserviceOptions`

| Property | Type | Default | Description |
| --- | --- | --- | --- |
| `moodlePath` | `string` | required | Root of the Moodle source code. Absolute, relative to `process.cwd()`, or starting with `~/` (the home directory from `os.homedir()`, also on Windows, where `~\` works too; `~name` is not expanded). The Moodle 5.1+ layout with a `public/` web root is detected automatically. |
| `services` | `string[]` | `['*']` | Services to extract. An empty array extracts every service too. See [Service filters](#service-filters). |
| `concurrency` | `number` | `8` | Maximum number of isolated PHP processes used to retry, one by one, the services the batch process died on. |
| `timeout` | `number` | `15000` | Milliseconds the PHP sandbox may spend on one service without progress. Booting Moodle does not count: it has its own 60 s allowance. The stalled service is reported as `INTROSPECTION_FAILED` and the rest continue in a new batch process. |
| `progress` | `boolean \| (p: WebServiceProgress) => void` | off | `true` prints a live progress card on the terminal; a function receives progress snapshots instead. |

`moodlePath` must point at the Moodle root, the directory containing `version.php`
(or `public/version.php`). In Moodle 5.1+ the `public/` folder itself (the web root
and `$CFG->dirroot`) is accepted too: when it sits next to `lib/components.json`,
extraction runs from the folder that contains it, so both paths return the same
result. A parent directory that contains one or more Moodle installations is
rejected with `INVALID_MOODLE_PATH` and a message naming the subdirectories found.

### `ExtractWebserviceResult`

```ts
interface ExtractWebserviceResult {
    /** Successfully extracted services */
    schemas: WebServiceSchema[];
    /** Everything that failed: environment, filters, class resolution, introspection */
    errors: WebServiceExtractionError[];
}
```

`WebServiceExtractionError` and every error code are described in
[errors.md](errors.md).

When the environment itself is unusable (bad or unreadable `moodlePath`, no PHP, PHP < 8.0,
no `db/services.php` anywhere) the result is `{ schemas: [], errors: [oneError] }`. Check for
that case before treating an empty `schemas` array as "nothing matched":

```ts
const ENVIRONMENT_CODES = new Set(["INVALID_MOODLE_PATH", "PERMISSION_DENIED", "PHP_NOT_FOUND", "PHP_VERSION_UNSUPPORTED"]);
const fatal = errors.find((e) => e.code && ENVIRONMENT_CODES.has(e.code) && !e.serviceName);
```

A package installed without its PHP scripts (for example by a bundler that copies only the
compiled JavaScript) also returns a single error, `INTROSPECTION_FAILED` without
`serviceName`, listing every path searched. See [errors.md](errors.md#environment-errors).

### Service filters

| Filter | Matches |
| --- | --- |
| `'*'` (or omitting `services`, or `[]`) | every declared service |
| `'core_user_get_users'` | exactly that service |
| `'core_user_*'` | every service whose name starts with `core_user_` |

- Only a **trailing** `*` is a wildcard. `'*_get_users'` or `'core_*_users'` match
  literally and will not match anything.
- Filters are combined with OR, and duplicates are extracted once.
- A filter that matches no declared service produces a `SERVICE_NOT_FOUND` error whose
  `serviceName` is the filter itself. The other filters are still processed.

```ts
await extractWebservice({
    moodlePath: "./moodle",
    services: ["core_course_*", "mod_assign_get_assignments", "local_myplugin_*"],
});
```

### Progress reporting

```ts
interface WebServiceProgress {
    total: number;           // services queued for introspection
    completed: number;       // services finished, successfully or not
    currentService?: string; // last service processed
    percent: number;         // 0 to 100
    eta: string;             // e.g. '~3s left'
}
```

```ts
await extractWebservice({
    moodlePath: "./moodle",
    progress: (p) => process.stdout.write(`\r${p.percent}% ${p.eta}   `),
});
```

`progress: true` renders the built-in terminal card instead. Leave it off in CI logs or
when stdout is not a TTY.

### How a service is extracted

1. **Scan** every `**/db/services.php`. `node_modules`, `vendor`, `.git`, `tests`,
   `fixtures`, `localcache`, `pix`, `lang` and `install` are skipped. Symlinked plugin
   directories are followed, and each real directory is visited once.
2. **Read `$functions`** statically. Literal arrays, `$functions['x'] = [...]`, `+=`,
   `array_merge()` / `array_replace()` (also written `\array_merge()`), `unset()` and
   declarations inside `if` blocks are all understood (every branch of an `if` is
   included). `classname` can be a string or `X::class`, and `X::class` is resolved through
   the `use` statements of the file. A service whose declaration only PHP can evaluate,
   such as a concatenated `classname` or a definition held in a variable, is reported as
   an `INTROSPECTION_FAILED` error with its `serviceName`, not dropped.
3. **Resolve the class file**, through `classpath`, PSR-4 autoloading of `classes/`,
   subplugins and core subsystems. Subplugin types are read from each plugin's
   `db/subplugins.json`, or from `db/subplugins.php` when it has no JSON file, as Moodle
   does (the only format before 3.8, and a fallback up to 4.5). In Moodle 4.0+, a
   missing `methodname` defaults to `execute`.
4. **Introspect** each service in a headless PHP sandbox. The sandbox calls the real
   `{methodname}_parameters()` and `{methodname}_returns()` and serializes the
   `external_description` tree they return.

A service is only returned in `schemas` when **both** methods exist on the real class, run
without throwing, and do not depend on classes that are missing from the codebase.
Anything else is an error. The library never returns an empty or borrowed signature as a
success.

---

## Schema types

### `WebServiceSchema`

```ts
interface WebServiceSchema {
    /** Service name as declared in db/services.php, e.g. 'core_user_get_users' */
    name: string;
    /** Component whose db/services.php declares it: '<type>_<name>' for a plugin, 'core' for lib/db/services.php */
    component?: string;
    /** 'description' from db/services.php, whitespace-normalized */
    description?: string;
    /** Result of {method}_parameters() */
    parameters: WebServiceParametersSchema | null;
    /** Result of {method}_returns(); null when Moodle returns null (no return value) */
    returns: WebServiceReturnSchema | null;
}
```

### Schema nodes

Moodle describes parameters and returns with three classes. Each one maps to one node type:

| Moodle class | Node type | Distinguishing field |
| --- | --- | --- |
| `external_value` | `WebServiceValueSchema` | `type` |
| `external_single_structure`, `external_function_parameters` | `WebServiceObjectSchema` | `keys` |
| `external_multiple_structure` | `WebServiceArraySchema` | `content` |

```ts
interface WebServiceBaseSchema {
    kind?: WebServiceSchemaKind; // 'object' | 'array' | 'value' (the root of parameters is an 'object')
    description?: string;
    /** @deprecated use description */
    desc?: string;
    required?: number;
    default?: unknown;
    allownull?: boolean;
}

interface WebServiceValueSchema extends WebServiceBaseSchema {
    kind?: "value";
    type: string;                  // 'int', 'text', 'bool', 'raw', 'alphanumext', ...
    primitiveType?: PrimitiveType; // 'string' | 'number' | 'boolean'
}

interface WebServiceObjectSchema extends WebServiceBaseSchema {
    kind?: "object";
    keys: Record<string, WebServiceReturnSchema>;
}

interface WebServiceArraySchema extends WebServiceBaseSchema {
    kind?: "array";
    content: WebServiceReturnSchema;
}

type WebServiceParametersSchema = WebServiceObjectSchema;
type WebServiceReturnSchema = WebServiceValueSchema | WebServiceObjectSchema | WebServiceArraySchema;
```

### Field dictionary

| Field | Meaning |
| --- | --- |
| `kind` | Node classification, filled in for every extracted node. |
| `description` | Text the Moodle developer wrote for the field (`$desc` in PHP). Absent when empty. |
| `type` | Value of the `PARAM_*` constant, lowercase (`PARAM_INT` is `'int'`, `PARAM_RAW_TRIMMED` is `'raw_trimmed'`). |
| `primitiveType` | JSON primitive the value travels as. See [`resolvePrimitiveType`](#resolveprimitivetypetype). |
| `required` | `1` = `VALUE_REQUIRED`, `2` = `VALUE_OPTIONAL`, `0` = `VALUE_DEFAULT` (optional, Moodle fills in `default`). |
| `default` | Value Moodle uses when a `VALUE_DEFAULT` parameter is omitted; `null` otherwise. Defaults Moodle reads from the site configuration or the clock are not your site's: see [Values that depend on the site or the clock](#values-that-depend-on-the-site-or-the-clock). |
| `allownull` | Whether `null` is accepted (`NULL_ALLOWED`). Moodle's default for `external_value` is `true`. |
| `keys` | Child nodes of an object, in declaration order. |
| `content` | Node describing every element of an array. |

`core_course_view_course` as extracted from Moodle 4.5. Like most services that change data, it returns a `warnings` list:

```json
{
  "name": "core_course_view_course",
  "parameters": {
    "required": 1,
    "default": null,
    "allownull": false,
    "kind": "object",
    "keys": {
      "courseid": { "required": 1, "default": null, "allownull": true, "type": "int", "kind": "value", "primitiveType": "number", "description": "id of the course" },
      "sectionnumber": { "required": 0, "default": 0, "allownull": true, "type": "int", "kind": "value", "primitiveType": "number", "description": "section number" }
    }
  },
  "returns": {
    "required": 1,
    "default": null,
    "allownull": false,
    "kind": "object",
    "keys": {
      "status": { "required": 1, "default": null, "allownull": true, "type": "bool", "kind": "value", "primitiveType": "boolean", "description": "status: true if success" },
      "warnings": {
        "required": 2,
        "default": null,
        "allownull": false,
        "kind": "array",
        "content": {
          "required": 1,
          "default": null,
          "allownull": false,
          "kind": "object",
          "keys": {
            "item": { "required": 2, "default": null, "allownull": true, "type": "text", "kind": "value", "primitiveType": "string", "description": "item" },
            "itemid": { "required": 2, "default": null, "allownull": true, "type": "int", "kind": "value", "primitiveType": "number", "description": "item id" },
            "warningcode": { "required": 1, "default": null, "allownull": true, "type": "alphanum", "kind": "value", "primitiveType": "string", "description": "the warning code can be used by the client app to implement specific behaviour" },
            "message": { "required": 1, "default": null, "allownull": true, "type": "raw", "kind": "value", "primitiveType": "string", "description": "untranslated english message to explain the warning" }
          },
          "description": "warning"
        },
        "description": "list of warnings"
      }
    }
  },
  "description": "Log that the course was viewed"
}
```

### Values that depend on the site or the clock

Signatures are captured in a simulated site with no database. `$CFG` holds a fixed set of
values (`lang` is `en`, `calendartype` is `gregorian`), and every other setting reads as
never saved: `get_config('plugin', 'name')` returns `false` and `get_config('plugin')` an
empty object. When a signature method computes something from the site configuration or
from the current time, the schema shows what the simulated site produced, not what your
site would:

| Service | Field | Extracted value | On a real site |
| --- | --- | --- | --- |
| `core_course_create_courses` | `format`, `showgrades`, `newsitems`, `maxbytes`, `showreports`, `visible`, `groupmode`, `groupmodeforce` (`default`) | `null` | The course defaults set under *Site administration > Courses > Course default settings* |
| `core_user_create_users` | `lang`, `calendartype` (`default`) | `"en"`, `"gregorian"` | The site language and calendar type |
| `core_calendar_create_calendar_events` | `timestart` (`default`) | The time of the extraction | The time of the request. It changes on every extraction, so two runs over the same codebase differ in this value only |
| `mod_assign_save_submission`, `mod_assign_save_grade`, `mod_assign_save_grades` | keys of `plugindata` | Every installed submission or feedback plugin, since none has its `disabled` setting saved | Only the plugins enabled on the site |

The list was checked against Moodle 4.5, 5.2 and 5.3 by running the extraction with
different simulated values and comparing the results. Older releases can have more cases:
Moodle 2.5 also sets the `timeend` default of `core_calendar_get_calendar_events` with
`time()`. Plugins can add their own.

### Telling node kinds apart

`kind` is optional in the type, so narrow on the distinguishing field instead. That works
whether `kind` is present or not:

```ts
import type {
    WebServiceArraySchema,
    WebServiceObjectSchema,
    WebServiceReturnSchema,
} from "@didactika/moodle-client-schemas";

const isObject = (n: WebServiceReturnSchema): n is WebServiceObjectSchema => "keys" in n;
const isArray = (n: WebServiceReturnSchema): n is WebServiceArraySchema => "content" in n;
// anything else is a WebServiceValueSchema
```

[examples/07-walking-a-schema.ts](../examples/07-walking-a-schema.ts) shows a full
recursive walk.

---

## Code generation

### `generateWebserviceFiles(schemas, targetDir, options?)`

Writes one `.webservice.d.ts` per schema plus an `index.d.ts` barrel into `targetDir`.
The output is **declarations only**: types you can use with any HTTP client. Nothing in it
runs.

```ts
function generateWebserviceFiles(
    schemas: WebServiceSchema[],
    targetDir: string,
    options?: GenerateWebserviceFilesOptions
): Promise<void>;

interface GenerateWebserviceFilesOptions {
    /** Module that provides HttpMethod and MoodleResponse<T>. Default '@didactika/moodle-client' */
    importSource?: string;
    /** Add typed methods to the MoodleClient of importSource. Default false */
    augmentClient?: boolean;
}
```

| Option | Default | Effect |
| --- | --- | --- |
| `importSource` | `'@didactika/moodle-client'` | Module the barrel imports the `HttpMethod` and `MoodleResponse<T>` types from. Any module that exports them works. |
| `augmentClient` | `false` | When `true`, the barrel also declares that the `MoodleClient` of `importSource` has one method per service. See [Typed methods on your client](#typed-methods-on-your-client-augmentclient). |

- `targetDir` is created if it does not exist.
- Files generated by a previous run are removed first (see
  [`cleanPreviousWebserviceFiles`](#cleanpreviouswebservicefilesdir-isroot)). Your own
  files in the same directory are left alone.
- Throws [`MoodleGeneratorError`](errors.md#moodlegeneratorerror) with code
  `ERR_WRITE_PERMISSION_DENIED` when the directory is not writable. Any other filesystem
  error is rethrown unchanged.

```ts
const { schemas } = await extractWebservice({ moodlePath: "./moodle", services: ["core_user_*"] });
await generateWebserviceFiles(schemas, "./src/moodle-types");
```

### What gets generated

For `mod_sample_get_items`, the file `mod/sample/get_items.webservice.d.ts`:

```ts
/** Get sample items from fixture */
export interface ModSampleGetItemsParams {
    /** Course ID to filter */
    courseid: number | null;
    /** Optional text filter */
    filter?: string | null;
}

export interface ModSampleGetItemsReturns {
    items: Array<{
        id: number | null;
        title: string | null;
    }>;
}

export type ModSampleGetItemsReturn = ModSampleGetItemsReturns;
export type mod_sample_get_items_returns = ModSampleGetItemsReturns;
```

Mapping rules:

| Schema | TypeScript |
| --- | --- |
| `required: 1` | required property |
| `required: 0` or `2`, in `Params` | optional property (`?`): the caller may omit it |
| `required: 0` value, in `Returns` | required property: Moodle fills a missing one with its `default` |
| `required: 2`, or `required: 0` object or array, in `Returns` | optional property (`?`): Moodle leaves a missing one out |
| `allownull: true` | `\| null` added to the type |
| `primitiveType` | `string`, `number` or `boolean` |
| array node | `T[]`, or `Array<...>` when the element type is an object or a union |
| object node | inline object type, or an `interface` at the top level |
| `returns: null` | `type XReturns = unknown` |
| `description` | JSDoc comment |

The `index.d.ts` barrel re-exports every file and describes all services in one
interface:

```ts
import type { MoodleResponse, HttpMethod } from "@didactika/moodle-client";
export * from './mod/sample/get_items.webservice.js';

import type { ModSampleGetItemsParams, ModSampleGetItemsReturns } from './mod/sample/get_items.webservice.js';

export interface GeneratedMoodleServices {
    mod_sample_get_items(params: ModSampleGetItemsParams, method?: HttpMethod): Promise<MoodleResponse<ModSampleGetItemsReturns>>;
}
```

`params` is optional in a method signature when the service has no required parameter.

Relative imports carry the `.js` extension, which TypeScript resolves to the `.d.ts` files, so
the barrel compiles with any `moduleResolution`: `node`, `bundler` or `NodeNext`. In a `NodeNext`
project, import the barrel with its extension too (`./moodle-types/index.js`), and give
`importSource` one when it is a relative path (`'../my-client.js'`).

### Using the generated types

By default the generated files only **describe** services. Use them with whatever client
you already have:

```ts
import type { CoreCourseGetCoursesParams, CoreCourseGetCoursesReturns } from "./moodle-types";

const params: CoreCourseGetCoursesParams = { options: { ids: [1] } };
const courses = await myClient.call<CoreCourseGetCoursesReturns>("core_course_get_courses", params);
```

`GeneratedMoodleServices` is also usable on its own, for example to type a wrapper object
or to look up a service's types by name:

```ts
import type { GeneratedMoodleServices } from "./moodle-types";

type CourseCall = GeneratedMoodleServices["core_course_get_courses"];
```

### Typed methods on your client (`augmentClient`)

With `augmentClient: true`, the barrel ends with a
[module augmentation](https://www.typescriptlang.org/docs/handbook/declaration-merging.html#module-augmentation):

```ts
declare module "<importSource>" {
    interface MoodleClient extends GeneratedMoodleServices {}
}
```

This tells TypeScript that the `MoodleClient` exported by `importSource` has one method per
service, so `client.core_course_get_courses(params)` type-checks with typed parameters and
response. **It only adds types.** The method must also exist on the client object when the
program runs; otherwise the call compiles and then throws
`TypeError: client.core_course_get_courses is not a function`. That is why this option is off
by default.

Enable it only when the client answers every service name with a function, typically
through a `Proxy`. [examples/09-custom-client](../examples/09-custom-client/) is a complete,
tested implementation.

#### What the `importSource` module must provide

`importSource` is copied verbatim into `index.d.ts`. It can be a package name
(`'@acme/moodle'`). A relative path also works, but it is resolved **from
`targetDir/index.d.ts`**, not from your script. So with `targetDir = './src/moodle-types'`, a
client in `./src/my-client.ts` needs `importSource: '../my-client'`.

| The module... | Result |
| --- | --- |
| cannot be resolved | `TS2307: Cannot find module '…'` in `index.d.ts` |
| does not export `HttpMethod` or `MoodleResponse` | `TS2305` / `TS2459` in `index.d.ts` |
| does not export `MoodleClient` (with `augmentClient: true`) | **no error**: the augmentation silently declares a new, unused `MoodleClient` interface, and your client gets no methods |
| exports all three | the methods appear on `MoodleClient` with typed parameters and responses |

`MoodleResponse` must be generic (`MoodleResponse<T>`). The barrel also has to be part of
the compilation: list `targetDir` in your `tsconfig.json` `include`, or add
`import type {} from './moodle-types'` in a file that is compiled.

#### At runtime

| Client | With `augmentClient: true` |
| --- | --- |
| Answers any service name with a function (e.g. a `Proxy`, as in example 09) | Works |
| Exposes services some other way, e.g. under a namespace (`client.webservice.x()`) | Compiles, then throws `TypeError: ... is not a function`. Leave `augmentClient` off and use the types as shown in [Using the generated types](#using-the-generated-types) |
| Has no per-service methods at all | Compiles, then throws the same `TypeError` |

### `cleanPreviousWebserviceFiles(dir, isRoot?)`

```ts
function cleanPreviousWebserviceFiles(dir: string, isRoot?: boolean): Promise<boolean>;
```

Removes what a previous generation produced. It returns `true` if anything was removed.

- It deletes `*.webservice.ts`, `*.webservice.d.ts`, `*.webservice-client.ts` and
  `*.webservice-client.d.ts` at any depth.
- It deletes `index.ts`, `index.d.ts` and `index.d.mts` **only at the root** and only when
  they contain a generated barrel.
- It prunes directories only when they became empty because of those deletions.
- It never touches other files or directories, including empty directories you created.

`generateWebserviceFiles` already calls this. Call it yourself to delete generated types
without regenerating them.

### `emitWebserviceCode(schema)`

```ts
function emitWebserviceCode(schema: WebServiceSchema): string;
```

Returns the source of one `.webservice.d.ts` file, as shown above, without touching the
disk.

### `emitBarrelCode(services, options?)`

```ts
function emitBarrelCode(services: GeneratedServiceMetadata[], options?: BarrelEmitterOptions): string;

// Same options as generateWebserviceFiles
interface BarrelEmitterOptions {
    importSource?: string;
    augmentClient?: boolean;
}

interface GeneratedServiceMetadata {
    name: string;               // 'core_course_get_courses'
    relativeImportPath: string; // './core/course/get_courses.webservice.js', used verbatim
    hasRequiredParams: boolean;
    description?: string;
    paramsDescription?: string;
    returnsDescription?: string;
}
```

Returns the source of the barrel. Combine it with `emitWebserviceCode` when you need a
layout that `generateWebserviceFiles` does not produce, for example one file per
component (see [examples/08-custom-output.ts](../examples/08-custom-output.ts)).

### `resolveWebserviceFilePath(name, component?)`

```ts
resolveWebserviceFilePath("core_course_get_courses"); // 'core/course/get_courses.webservice.d.ts'
resolveWebserviceFilePath("tool_mobile_call");        // 'tool/mobile/call.webservice.d.ts'
resolveWebserviceFilePath("local_sync");              // 'local/sync.webservice.d.ts'
resolveWebserviceFilePath("ping");                    // 'ping.webservice.d.ts'
resolveWebserviceFilePath("tool_admin_presets_delete_preset", "tool_admin_presets");
// 'tool/admin_presets/delete_preset.webservice.d.ts'
```

With the `component` of the schema, a plugin's services go under `<type>/<name>/`, also when
the plugin name has underscores. Without it, and for `core`, the first two `_`-separated
segments of the name become directories, so `tool_admin_presets_delete_preset` would land in
`tool/admin/`. `generateWebserviceFiles` passes `schema.component`.

### `toFullPascalCase(name)`

```ts
toFullPascalCase("core_course_get_courses"); // 'CoreCourseGetCourses'
```

This is the prefix of the generated `...Params` / `...Returns` names. Nothing is
abbreviated.

### `hasRequiredParameters(schema)`

```ts
function hasRequiredParameters(schema: WebServiceSchema): boolean;
```

`true` when at least one top-level parameter has `required: 1`.

---

## Utilities

### `resolvePrimitiveType(type)`

```ts
resolvePrimitiveType("int");       // 'number'
resolvePrimitiveType("PARAM_FLOAT"); // 'number'
resolvePrimitiveType("bool");      // 'boolean'
resolvePrimitiveType("notags");    // 'string'
resolvePrimitiveType(undefined);   // 'string'
```

`int`, `integer`, `float` and `number` (with or without a `param_` prefix, any case) map
to `'number'`. `bool` and `boolean` map to `'boolean'`. Everything else maps to `'string'`.
Extracted value nodes already carry the result in `primitiveType`.

### `sanitizeDescription(text)`

```ts
sanitizeDescription("List of items.\n   Indented text."); // 'List of items. Indented text.'
sanitizeDescription("  \n\t ");                            // undefined
```

Collapses newlines, tabs and repeated spaces. Returns `undefined` for blank text or a
non-string. Extracted descriptions have already been through it.

---

## Errors

- `extractWebservice` reports failures as data: `WebServiceExtractionError` objects with a
  `WebServiceErrorCode`.
- `generateWebserviceFiles` throws a `MoodleGeneratorError`.
- `mapExtractionErrorToGeneratorError` and `formatError` turn either kind into a
  user-facing message.

All of them are covered in [errors.md](errors.md).
