<?php
declare(strict_types=1);

namespace Didactika\MoodleClientSchemas\Bootstrap;

require_once __DIR__ . '/syntax-normalizer.php';

/**
 * Replaces the file:// stream wrapper so that every PHP file included while it is registered is
 * compiled from its SyntaxNormalizer::normalizeSource() version. The codebase is read in place and
 * never written: the normalized source only lives in memory, and every other filesystem operation
 * is forwarded to the native wrapper unchanged.
 */
final class LegacySyntaxStreamWrapper {
    /** Flag PHP sets in $options when include/require opens a file (STREAM_OPEN_FOR_INCLUDE, not exposed to userland). */
    private const OPEN_FOR_INCLUDE = 0x80;

    /** @var resource|null Stream context PHP assigns to each wrapper instance. */
    public $context;

    /** @var resource|null Open file or directory handle. */
    private $handle;

    /**
     * Routes file:// through this wrapper.
     *
     * @return void
     */
    public static function register(): void {
        stream_wrapper_unregister('file');
        stream_wrapper_register('file', self::class);
    }

    /**
     * Runs a filesystem operation on the native wrapper.
     *
     * @param callable $operation Operation to run.
     * @return mixed Operation result.
     */
    private static function native(callable $operation) {
        stream_wrapper_restore('file');
        try {
            return $operation();
        } finally {
            self::register();
        }
    }

    /**
     * Opens a file: from its normalized source when PHP includes it, natively otherwise.
     *
     * @param string $path File path.
     * @param string $mode fopen() mode.
     * @param int $options Stream options set by PHP.
     * @param string|null $openedPath Path PHP records for the opened file.
     * @return bool True on success.
     */
    public function stream_open(string $path, string $mode, int $options, ?string &$openedPath): bool {
        $usePath = (bool) ($options & STREAM_USE_PATH);
        if ($options & self::OPEN_FOR_INCLUDE) {
            return $this->openNormalized($path, $usePath, $openedPath);
        }
        $this->handle = self::native(fn () => $this->context
            ? fopen($path, $mode, $usePath, $this->context)
            : fopen($path, $mode, $usePath));
        return $this->handle !== false;
    }

    /**
     * Serves the normalized source of an included file from memory.
     *
     * @param string $path Included path.
     * @param bool $usePath Whether to search the include_path.
     * @param string|null $openedPath Path PHP records for the included file.
     * @return bool True on success.
     */
    private function openNormalized(string $path, bool $usePath, ?string &$openedPath): bool {
        $resolved = $usePath ? self::native(fn () => stream_resolve_include_path($path)) : $path;
        $source = $resolved === false ? false : self::native(fn () => file_get_contents($resolved));
        if ($source === false) {
            return false;
        }
        $this->handle = fopen('php://memory', 'r+b');
        fwrite($this->handle, SyntaxNormalizer::normalizeSource($source));
        rewind($this->handle);
        $openedPath = $resolved;
        return true;
    }

    public function stream_read(int $count) {
        return fread($this->handle, $count);
    }

    public function stream_write(string $data) {
        return fwrite($this->handle, $data);
    }

    public function stream_eof(): bool {
        return feof($this->handle);
    }

    public function stream_tell() {
        return ftell($this->handle);
    }

    public function stream_seek(int $offset, int $whence = SEEK_SET): bool {
        return fseek($this->handle, $offset, $whence) === 0;
    }

    public function stream_flush(): bool {
        return fflush($this->handle);
    }

    public function stream_stat() {
        return fstat($this->handle);
    }

    public function stream_truncate(int $size): bool {
        return ftruncate($this->handle, $size);
    }

    /**
     * Locks the open file. PHP first calls it with 0 to ask whether locking is supported.
     *
     * @param int $operation LOCK_* operation, or 0 for the support check.
     * @return bool True on success.
     */
    public function stream_lock(int $operation): bool {
        return $operation === 0 ? true : flock($this->handle, $operation);
    }

    public function stream_cast(int $castAs) {
        return $this->handle;
    }

    public function stream_set_option(int $option, int $arg1, ?int $arg2): bool {
        return false;
    }

    public function stream_close(): void {
        fclose($this->handle);
    }

    /**
     * Applies touch, chmod, chown and chgrp natively.
     *
     * @param string $path File path.
     * @param int $option STREAM_META_* operation.
     * @param mixed $value Operation argument.
     * @return bool True on success.
     */
    public function stream_metadata(string $path, int $option, $value): bool {
        return self::native(function () use ($path, $option, $value) {
            switch ($option) {
                case STREAM_META_TOUCH:
                    return touch($path, ...array_values((array) $value));
                case STREAM_META_ACCESS:
                    return chmod($path, $value);
                case STREAM_META_OWNER_NAME:
                case STREAM_META_OWNER:
                    return chown($path, $value);
                case STREAM_META_GROUP_NAME:
                case STREAM_META_GROUP:
                    return chgrp($path, $value);
            }
            return false;
        });
    }

    /**
     * Stats a path natively, silently when PHP asks for it (file_exists, is_file, ...).
     *
     * @param string $path File path.
     * @param int $flags STREAM_URL_STAT_* flags.
     * @return array|false Stat array, or false when the path does not exist.
     */
    public function url_stat(string $path, int $flags) {
        $statLink = (bool) ($flags & STREAM_URL_STAT_LINK);
        $quiet = (bool) ($flags & STREAM_URL_STAT_QUIET);
        return self::native(function () use ($path, $statLink, $quiet) {
            if ($quiet) {
                return $statLink ? @lstat($path) : @stat($path);
            }
            return $statLink ? lstat($path) : stat($path);
        });
    }

    public function unlink(string $path): bool {
        return self::native(fn () => $this->context ? unlink($path, $this->context) : unlink($path));
    }

    public function rename(string $from, string $to): bool {
        return self::native(fn () => $this->context ? rename($from, $to, $this->context) : rename($from, $to));
    }

    public function mkdir(string $path, int $mode, int $options): bool {
        $recursive = (bool) ($options & STREAM_MKDIR_RECURSIVE);
        return self::native(fn () => $this->context
            ? mkdir($path, $mode, $recursive, $this->context)
            : mkdir($path, $mode, $recursive));
    }

    public function rmdir(string $path, int $options): bool {
        return self::native(fn () => $this->context ? rmdir($path, $this->context) : rmdir($path));
    }

    public function dir_opendir(string $path, int $options): bool {
        $this->handle = self::native(fn () => $this->context ? opendir($path, $this->context) : opendir($path));
        return $this->handle !== false;
    }

    public function dir_readdir() {
        return readdir($this->handle);
    }

    public function dir_rewinddir(): bool {
        rewinddir($this->handle);
        return true;
    }

    public function dir_closedir(): bool {
        closedir($this->handle);
        return true;
    }
}
