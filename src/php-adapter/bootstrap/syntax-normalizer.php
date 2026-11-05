<?php
declare(strict_types=1);

namespace Didactika\MoodleClientSchemas\Bootstrap;

/**
 * Normalizes legacy Moodle PHP 5/7 syntax for compatibility with modern PHP 8+ runtimes.
 */
class SyntaxNormalizer {
    /**
     * Determines whether the target Moodle codebase is a legacy version (Moodle < 4.0).
     *
     * @param string $moodleRoot Moodle root path.
     * @return bool True if Moodle is version < 4.0.
     */
    public static function isLegacyMoodle(string $moodleRoot): bool {
        $candidates = [
            $moodleRoot . '/version.php',
            $moodleRoot . '/public/version.php'
        ];
        foreach ($candidates as $candidate) {
            if (file_exists($candidate)) {
                $content = @file_get_contents($candidate);
                if ($content && preg_match('/\$version\s*=\s*([0-9]+)/', $content, $matches)) {
                    $versionNumber = (int)$matches[1];
                    // 2022041900 corresponds to Moodle 4.0 release
                    if ($versionNumber >= 2022041900) {
                        return false;
                    }
                }
            }
        }
        return true;
    }

    /**
     * Rewrites the legacy constructs of one PHP source that PHP 8 rejects. Source without them is
     * returned unchanged.
     *
     * @param string $content PHP source code.
     * @return string Source code PHP 8 can compile.
     */
    public static function normalizeSource(string $content): string {
        // 1. Remove legacy class object extends stdClass (renamed to avoid reserved keyword and preserve balanced braces)
        if (str_contains($content, 'class object extends stdClass')) {
            $content = preg_replace('/class\s+object\s+extends\s+stdClass/i', 'class moodle_deprecated_object extends stdClass', $content);
        }

        // 2. Normalize method signatures for LSP compatibility in PHP 8
        if (str_contains($content, 'function get_level_name(')) {
            $content = preg_replace('/(function\s+get_level_name)\s*\([^)]*\)/i', '$1($contextlevel = null)', $content);
        }

        if (str_contains($content, 'function get_context_name(')) {
            $content = preg_replace('/(function\s+get_context_name)\s*\([^)]*\)/i', '$1($withprefix = true, $short = false)', $content);
        }

        // 3. Safe tokenizer-based $var{0} to $var[0] conversion (avoids breaking string interpolation)
        if (str_contains($content, '{') && preg_match('/\$[a-zA-Z0-9_]+\s*\{/', $content)) {
            try {
                $content = self::convertCurlyBraceOffsets($content);
            } catch (\Throwable $e) {
                // Keep original content on tokenization error
            }
        }

        return $content;
    }

    /**
     * Converts every $var{...} string offset into $var[...] at token level.
     *
     * @param string $content PHP source code.
     * @return string Source code with bracket offsets.
     */
    private static function convertCurlyBraceOffsets(string $content): string {
        $tokens = token_get_all($content);
        $normalizedContent = '';
        $count = count($tokens);

        for ($i = 0; $i < $count; $i++) {
            $t = $tokens[$i];

            if (is_array($t) && $t[0] === T_VARIABLE) {
                $next = $i + 1;
                while ($next < $count && is_array($tokens[$next]) && $tokens[$next][0] === T_WHITESPACE) {
                    $next++;
                }
                if ($next < $count && $tokens[$next] === '{') {
                    $depth = 1;
                    $closing = $next + 1;
                    while ($closing < $count && $depth > 0) {
                        if ($tokens[$closing] === '{') {
                            $depth++;
                        } elseif ($tokens[$closing] === '}') {
                            $depth--;
                        }
                        if ($depth === 0) {
                            break;
                        }
                        $closing++;
                    }
                    if ($closing < $count && $tokens[$closing] === '}') {
                        $tokens[$next] = '[';
                        $tokens[$closing] = ']';
                    }
                }
            }

            $normalizedContent .= is_array($t) ? $t[1] : $t;
        }

        return $normalizedContent;
    }
}
