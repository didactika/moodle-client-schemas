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

        // 4. Per-class static variables in methods. Since PHP 8.1 an inherited method shares its static
        // variables with the parent class, so core\persistent::properties_definition() returned the
        // properties of the first persistent loaded for every other one.
        if (preg_match('/\bstatic\s+\$/', $content)) {
            try {
                $content = self::convertMethodStaticVariables($content);
            } catch (\Throwable $e) {
                // Keep original content on tokenization error
            }
        }

        return $content;
    }

    /**
     * Rewrites every static variable declared in a class method so each class keeps its own copy, keyed by
     * static::class, as PHP < 8.1 did. Functions and closures keep their static variables untouched, and
     * the rewritten declaration spans the same lines.
     *
     * @param string $content PHP source code.
     * @return string Source code with per-class method static variables.
     */
    private static function convertMethodStaticVariables(string $content): string {
        $tokens = token_get_all($content);
        $count = count($tokens);
        $scopes = [];
        $opening = null;
        $holders = 0;
        $output = '';

        for ($i = 0; $i < $count; $i++) {
            $token = $tokens[$i];
            if (is_array($token) && $token[0] === T_STATIC && self::isInMethod($scopes) && self::nextIsVariable($tokens, $i)) {
                $end = self::findStatementEnd($tokens, $i);
                $output .= self::buildPerClassStatics($tokens, $i + 1, $end, ++$holders);
                $i = $end;
                continue;
            }
            $opening = self::trackScope($tokens, $i, $scopes, $opening);
            $output .= is_array($token) ? $token[1] : $token;
        }

        return $output;
    }

    /**
     * Updates the stack of open braces ('class', 'method', 'function' or 'block') for one token.
     *
     * @param array $tokens Source tokens.
     * @param int $i Current token index.
     * @param string[] $scopes Open scopes, innermost last.
     * @param string|null $opening Scope the next '{' opens ('class' or 'function'), if any.
     * @return string|null Scope the next '{' opens after this token.
     */
    private static function trackScope(array $tokens, int $i, array &$scopes, ?string $opening): ?string {
        $token = $tokens[$i];
        $id = is_array($token) ? $token[0] : null;
        if (in_array($id, [T_CLASS, T_TRAIT, T_INTERFACE], true) && self::previousSignificant($tokens, $i) !== T_DOUBLE_COLON) {
            return 'class';
        }
        if ($id === T_FUNCTION) {
            return 'function';
        }
        if ($id === T_CURLY_OPEN || $id === T_DOLLAR_OPEN_CURLY_BRACES) {
            $scopes[] = 'block';
            return $opening;
        }
        if ($token === '{') {
            $scopes[] = self::openedScope($scopes, $opening);
            return null;
        }
        if ($token === '}') {
            array_pop($scopes);
        }
        // An abstract or interface method ends with ';' instead of a body.
        return ($token === ';' && $opening === 'function') ? null : $opening;
    }

    /**
     * Names the scope a '{' opens.
     *
     * @param string[] $scopes Open scopes, innermost last.
     * @param string|null $opening Pending declaration.
     * @return string 'class', 'method' (a function directly in a class body), 'function' or 'block'.
     */
    private static function openedScope(array $scopes, ?string $opening): string {
        if ($opening === 'function') {
            return end($scopes) === 'class' ? 'method' : 'function';
        }
        return $opening ?? 'block';
    }

    /**
     * Checks whether the innermost function-like scope is a class method.
     *
     * @param string[] $scopes Open scopes, innermost last.
     * @return bool True inside a method body, outside any nested function or closure.
     */
    private static function isInMethod(array $scopes): bool {
        foreach (array_reverse($scopes) as $scope) {
            if ($scope === 'method' || $scope === 'function') {
                return $scope === 'method';
            }
        }
        return false;
    }

    /**
     * Checks whether the next significant token is a variable (`static $x`, not `static::` or `static function`).
     *
     * @param array $tokens Source tokens.
     * @param int $i Index of the static keyword.
     * @return bool True for a static variable declaration.
     */
    private static function nextIsVariable(array $tokens, int $i): bool {
        $next = $i + 1;
        while (isset($tokens[$next]) && is_array($tokens[$next]) && $tokens[$next][0] === T_WHITESPACE) {
            $next++;
        }
        return isset($tokens[$next]) && is_array($tokens[$next]) && $tokens[$next][0] === T_VARIABLE;
    }

    /**
     * Returns the id of the previous token that is not whitespace or a comment.
     *
     * @param array $tokens Source tokens.
     * @param int $i Current token index.
     * @return int|string|null Token id, character, or null at the start of the file.
     */
    private static function previousSignificant(array $tokens, int $i) {
        for ($j = $i - 1; $j >= 0; $j--) {
            $token = $tokens[$j];
            if (!is_array($token)) {
                return $token;
            }
            if (!in_array($token[0], [T_WHITESPACE, T_COMMENT, T_DOC_COMMENT], true)) {
                return $token[0];
            }
        }
        return null;
    }

    /**
     * Finds the ';' ending the statement that starts at $i, skipping nested brackets.
     *
     * @param array $tokens Source tokens.
     * @param int $i Statement start.
     * @return int Index of the terminating ';'.
     */
    private static function findStatementEnd(array $tokens, int $i): int {
        $depth = 0;
        $count = count($tokens);
        for ($j = $i; $j < $count; $j++) {
            $token = $tokens[$j];
            if (in_array($token, ['(', '[', '{'], true) || (is_array($token) && in_array($token[0], [T_CURLY_OPEN, T_DOLLAR_OPEN_CURLY_BRACES], true))) {
                $depth++;
            } elseif (in_array($token, [')', ']', '}'], true)) {
                $depth--;
            } elseif ($token === ';' && $depth === 0) {
                return $j;
            }
        }
        throw new \RuntimeException('Unterminated static declaration');
    }

    /**
     * Builds the per-class replacement of `static $a = x, $b;` (tokens $from..$end, ';' included).
     *
     * @param array $tokens Source tokens.
     * @param int $from First token after the static keyword.
     * @param int $end Index of the terminating ';'.
     * @param int $holder Unique number of the holder variable in this file.
     * @return string Replacement code, with as many line breaks as the original declaration.
     */
    private static function buildPerClassStatics(array $tokens, int $from, int $end, int $holder): string {
        $original = 'static';
        $declarations = [[]];
        $depth = 0;
        for ($j = $from; $j < $end; $j++) {
            $text = is_array($tokens[$j]) ? $tokens[$j][1] : $tokens[$j];
            $original .= $text;
            $depth += in_array($text, ['(', '[', '{'], true) ? 1 : (in_array($text, [')', ']', '}'], true) ? -1 : 0);
            if ($text === ',' && $depth === 0) {
                $declarations[] = [];
                continue;
            }
            $declarations[count($declarations) - 1][] = $tokens[$j];
        }
        $original .= ';';

        $slot = "\$__mcs_static_{$holder}[static::class]";
        $initial = [];
        $bindings = '';
        foreach ($declarations as $declaration) {
            [$name, $value] = self::splitStaticDeclaration($declaration);
            $key = var_export(substr($name, 1), true);
            $initial[] = "{$key} => {$value}";
            $bindings .= " {$name} = &{$slot}[{$key}];";
        }
        $code = "static \$__mcs_static_{$holder} = []; if (!isset({$slot})) { {$slot} = [" . implode(', ', $initial) . "]; }{$bindings}";
        return $code . str_repeat("\n", max(0, substr_count($original, "\n") - substr_count($code, "\n")));
    }

    /**
     * Splits one `$name = value` declaration into its variable name and initial value source.
     *
     * @param array $declaration Tokens of the declaration.
     * @return array{0: string, 1: string} Variable name and value source ('null' when there is none).
     */
    private static function splitStaticDeclaration(array $declaration): array {
        $name = '';
        $value = null;
        foreach ($declaration as $token) {
            $text = is_array($token) ? $token[1] : $token;
            if ($value !== null) {
                $value .= $text;
            } elseif ($text === '=') {
                $value = '';
            } elseif (is_array($token) && $token[0] === T_VARIABLE) {
                $name = $text;
            }
        }
        return [$name, $value === null || trim($value) === '' ? 'null' : $value];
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
