<?php
declare(strict_types=1);

namespace Didactika\MoodleClientSchemas\Introspection;

use Didactika\MoodleClientSchemas\Autoloader\JitAutoloader;

/**
 * Raised when a service signature cannot be extracted faithfully.
 * Carries a machine-readable WebServiceErrorCode so the TypeScript side never parses messages.
 */
class IntrospectionException extends \RuntimeException {
    public const CLASS_NOT_FOUND = 'CLASS_NOT_FOUND';
    public const PERMISSION_DENIED = 'PERMISSION_DENIED';
    public const INTROSPECTION_FAILED = 'INTROSPECTION_FAILED';

    /** @var string Machine-readable error code */
    private string $errorCode;

    /**
     * @param string $message Human-readable message.
     * @param string $errorCode Machine-readable error code.
     * @param \Throwable|null $previous Wrapped exception.
     */
    public function __construct(string $message, string $errorCode = self::INTROSPECTION_FAILED, ?\Throwable $previous = null) {
        parent::__construct($message, 0, $previous);
        $this->errorCode = $errorCode;
    }

    /**
     * @return string Machine-readable error code.
     */
    public function getErrorCode(): string {
        return $this->errorCode;
    }

    /**
     * Resolves the error code of any throwable; foreign exceptions are introspection failures.
     *
     * @param \Throwable $e Caught exception.
     * @return string Machine-readable error code.
     */
    public static function codeOf(\Throwable $e): string {
        return $e instanceof self ? $e->getErrorCode() : self::INTROSPECTION_FAILED;
    }
}

/**
 * Strict signature introspector mirroring Moodle's external_api::external_function_info contract:
 * the service class must really exist and expose both {method}_parameters() and {method}_returns().
 */
class SignatureIntrospector {
    /**
     * Loads the real service class without letting the JIT autoloader synthesize a stub for it.
     *
     * @param string $className Service class name.
     * @return string Normalized class name without leading backslash.
     * @throws IntrospectionException When the class does not exist in the Moodle codebase.
     */
    public static function loadServiceClass(string $className): string {
        $cleanClass = ltrim($className, '\\');
        JitAutoloader::protect($cleanClass);
        try {
            $exists = class_exists($cleanClass);
        } finally {
            JitAutoloader::release($cleanClass);
        }
        if (!$exists || JitAutoloader::isSynthesized($cleanClass)) {
            throw new IntrospectionException(
                "Class '{$cleanClass}' was not found in the Moodle codebase",
                IntrospectionException::CLASS_NOT_FOUND
            );
        }
        return $cleanClass;
    }

    /**
     * Invokes {method}_{type}() on the service class, failing when the method is missing or throws.
     *
     * @param string $className Loaded class name.
     * @param string $methodName Service method name.
     * @param string $type Signature type ('parameters' or 'returns').
     * @return mixed Signature description returned by Moodle.
     * @throws IntrospectionException When the method is missing or fails.
     */
    public static function callSignatureMethod(string $className, string $methodName, string $type) {
        $target = "{$methodName}_{$type}";
        if (!method_exists($className, $target)) {
            throw new IntrospectionException("Method {$className}::{$target}() does not exist");
        }
        try {
            return call_user_func([$className, $target]);
        } catch (\Throwable $e) {
            throw new IntrospectionException(
                "{$className}::{$target}() threw " . get_class($e) . ': ' . $e->getMessage(),
                IntrospectionException::INTROSPECTION_FAILED,
                $e
            );
        }
    }

    /**
     * Collects the synthesized classes that nodes of a signature tree are, or extend.
     * Only what ends up in the signature counts: helpers built on the side are ignored.
     *
     * @param mixed $node Signature node, array of nodes or scalar.
     * @param \SplObjectStorage $visited Objects already walked, guarding against cycles.
     * @return string[] Synthesized class names found in the tree.
     */
    public static function collectSyntheticNodeClasses($node, \SplObjectStorage $visited): array {
        if (is_array($node)) {
            return self::collectSyntheticChildClasses($node, $visited);
        }
        if (!is_object($node) || isset($visited[$node])) {
            return [];
        }
        $visited[$node] = true;
        $classes = array_merge([get_class($node)], array_values(class_parents($node)));
        $synthesized = array_values(array_filter($classes, [JitAutoloader::class, 'isSynthesized']));
        return array_merge($synthesized, self::collectSyntheticChildClasses(get_object_vars($node), $visited));
    }

    /**
     * Collects the synthesized classes found under each child of a signature node.
     *
     * @param array $children Child nodes.
     * @param \SplObjectStorage $visited Objects already walked.
     * @return string[] Synthesized class names found under the children.
     */
    private static function collectSyntheticChildClasses(array $children, \SplObjectStorage $visited): array {
        $found = [];
        foreach ($children as $child) {
            $found = array_merge($found, self::collectSyntheticNodeClasses($child, $visited));
        }
        return $found;
    }

    /**
     * Fails when the extracted signature relied on structures synthesized by the JIT autoloader:
     * either a synthetic structure method was invoked, or a node of the signature is a synthesized class.
     *
     * @param array $signature Extracted signature.
     * @return void
     * @throws IntrospectionException When synthetic fallback structures were used.
     */
    public static function assertNoSyntheticStructures(array $signature): void {
        $fallbacks = array_values(array_unique(array_merge(
            JitAutoloader::getFallbackUsages(),
            self::collectSyntheticNodeClasses($signature, new \SplObjectStorage())
        )));
        if (!empty($fallbacks)) {
            throw new IntrospectionException(
                'Signature depends on classes missing from the Moodle codebase (synthetic stubs used: ' . implode(', ', $fallbacks) . ')'
            );
        }
    }

    /**
     * Extracts the parameters and returns signature of a single service.
     *
     * @param string $className Service class name.
     * @param string $methodName Service method name.
     * @return array{parameters: mixed, returns: mixed} Extracted signature.
     * @throws IntrospectionException When the signature cannot be extracted faithfully.
     */
    public static function introspect(string $className, string $methodName): array {
        JitAutoloader::resetFallbackUsages();
        $cleanClass = self::loadServiceClass($className);
        $signature = [
            'parameters' => self::callSignatureMethod($cleanClass, $methodName, 'parameters'),
            'returns'    => self::callSignatureMethod($cleanClass, $methodName, 'returns')
        ];
        self::assertNoSyntheticStructures($signature);
        return $signature;
    }

    /**
     * Resolves the full path on disk of a class file given relative to the Moodle root, trying the
     * mocked $CFG->dirroot and the root itself, without a leading public/ (Moodle 5.1+) and without a
     * leading folder named like dirroot.
     *
     * @param object $cfg Moodle $CFG mock.
     * @param string $moodleRoot Root path.
     * @param string $cleanFile Relative class file, without a leading slash.
     * @return string|null Existing path, or null when no candidate exists.
     */
    public static function resolveClassFile(object $cfg, string $moodleRoot, string $cleanFile): ?string {
        $candidatePaths = [
            $cfg->dirroot . '/' . $cleanFile,
            $moodleRoot . '/' . $cleanFile
        ];

        if (str_starts_with($cleanFile, 'public/')) {
            $withoutPublic = substr($cleanFile, 7);
            $candidatePaths[] = $cfg->dirroot . '/' . $withoutPublic;
            $candidatePaths[] = $moodleRoot . '/' . $withoutPublic;
        }

        $dirrootName = basename($cfg->dirroot);
        if (strpos($cleanFile, $dirrootName . '/') === 0) {
            $candidatePaths[] = $cfg->dirroot . '/' . substr($cleanFile, strlen($dirrootName) + 1);
        }

        foreach ($candidatePaths as $candidate) {
            if (file_exists($candidate)) {
                return $candidate;
            }
        }
        return null;
    }

    /**
     * Ensures the service class can be loaded, distinguishing missing from unreadable files. The file
     * is the one TypeScript resolved by convention; when it does not exist, the class may still be
     * found by the Moodle autoloader (e.g. a class whose plugin directory TypeScript guessed wrong,
     * or the externallib.php of the owning component in Moodle 2.x), which is how Moodle loads a
     * service class without classpath.
     *
     * @param string|null $fullPath Resolved file path, or null when no candidate exists.
     * @param string $displayPath Path shown in error messages.
     * @param string $className Service class name.
     * @return string|null Readable file path to require, or null when the autoloader loaded the class.
     * @throws IntrospectionException When neither the file nor the autoloader provide the class, or the file is unreadable.
     */
    public static function assertLoadableFile(?string $fullPath, string $displayPath, string $className): ?string {
        if ($fullPath === null) {
            self::assertAutoloadable($className, $displayPath);
            return null;
        }
        if (!is_readable($fullPath)) {
            throw new IntrospectionException("Class file is not readable (permission denied): {$fullPath}", IntrospectionException::PERMISSION_DENIED);
        }
        return $fullPath;
    }

    /**
     * Loads a service class whose resolved file does not exist through the Moodle autoloader, without
     * letting the JIT autoloader synthesize it.
     *
     * @param string $className Service class name.
     * @param string $displayPath Resolved path shown in the error message.
     * @return void
     * @throws IntrospectionException When the Moodle autoloader does not find the class either.
     */
    private static function assertAutoloadable(string $className, string $displayPath): void {
        try {
            self::loadServiceClass($className);
        } catch (IntrospectionException $e) {
            throw new IntrospectionException(
                "Class file not found on disk: {$displayPath}, and the Moodle autoloader does not find class '" . ltrim($className, '\\') . "'",
                IntrospectionException::CLASS_NOT_FOUND
            );
        }
    }

    /**
     * Encodes a payload as JSON, replacing invalid UTF-8 sequences instead of failing.
     *
     * @param mixed $payload Payload to encode.
     * @return string JSON string.
     * @throws \JsonException When the payload cannot be encoded.
     */
    public static function encodeJson($payload): string {
        return json_encode(
            $payload,
            JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE | JSON_THROW_ON_ERROR
        );
    }
}
