/**
 * Outcome of reading the Moodle release from a version.php at a known location.
 */
export interface DirectVersionResult {
    /** Whether the version.php exists at that location */
    found: boolean;
    /** Release string read from it, or null when it declares none */
    release: string | null;
}
