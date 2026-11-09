/**
 * Converts exact snake_case Moodle webservice names to full PascalCase without shortening.
 * Example: `core_course_get_courses` -> `CoreCourseGetCourses`
 *
 * @param {string} name - Webservice snake_case name
 * @returns {string} Exact full PascalCase name
 */
export function toFullPascalCase(name: string): string {
    return name
        .split('_')
        .filter((part) => part.length > 0)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join('');
}

/**
 * Splits a service name by its first two segments: category/subcategory/action, category/action
 * or action.
 *
 * @param {string} webserviceName - The Moodle webservice function name
 * @returns {string[]} Path segments
 */
function splitByName(webserviceName: string): string[] {
    const parts = webserviceName.split('_').filter((p) => p.length > 0);
    if (parts.length >= 3) {
        return [parts[0], parts[1], parts.slice(2).join('_')];
    }
    return parts.length === 2 ? parts : [webserviceName];
}

/**
 * Checks whether a plugin component prefixes the service name, so it can name the folders.
 *
 * @param {string} webserviceName - The Moodle webservice function name
 * @param {string | undefined} component - Component that declares the service
 * @returns {boolean} True for a plugin component the name starts with
 */
function isPluginPrefix(webserviceName: string, component: string | undefined): component is string {
    return component !== undefined && component !== 'core' && webserviceName.startsWith(`${component}_`);
}

/**
 * Splits a service name by the plugin that declares it: type/name/action.
 *
 * @param {string} webserviceName - The Moodle webservice function name
 * @param {string} component - Plugin component, `<type>_<name>`
 * @returns {string[]} Path segments
 */
function splitByComponent(webserviceName: string, component: string): string[] {
    const [type, ...name] = component.split('_');
    return [type, name.join('_'), webserviceName.slice(component.length + 1)];
}

/**
 * Resolves a Moodle webservice name into its organized hierarchical file path. With the component
 * that declares the service (`WebServiceSchema.component`), a plugin's services go under
 * `<type>/<name>/`, also when the plugin name has underscores; otherwise, and for core, the folders
 * come from the first two segments of the name:
 * - 3 or more segments: category/subcategory/action.webservice.d.ts
 * - 2 segments: category/action.webservice.d.ts
 * - 1 segment: action.webservice.d.ts
 *
 * Examples:
 * - `core_course_get_courses` -> `core/course/get_courses.webservice.d.ts`
 * - `mod_quiz_get_user_attempts` -> `mod/quiz/get_user_attempts.webservice.d.ts`
 * - `tool_admin_presets_delete_preset`, component 'tool_admin_presets' ->
 *   `tool/admin_presets/delete_preset.webservice.d.ts` (without it, `tool/admin/presets_delete_preset`)
 *
 * @param {string} webserviceName - The Moodle webservice function name
 * @param {string} [component] - Component that declares the service
 * @returns {string} Relative path for the generated webservice file
 */
export function resolveWebserviceFilePath(webserviceName: string, component?: string): string {
    const parts = isPluginPrefix(webserviceName, component)
        ? splitByComponent(webserviceName, component)
        : splitByName(webserviceName);
    return `${parts.join('/')}.webservice.d.ts`;
}
