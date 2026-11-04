<?php
// Minimal external API for the mock Moodle fixture, laid out like Moodle 4.2+: the classes live in
// core_external and the legacy global names are aliases. It only ships what the sample services use,
// so external_files is deliberately missing (tests rely on it to exercise a class the codebase lacks).

namespace core_external {
    abstract class external_description {
        public $desc;
        public $required;
        public $default;
        public $allownull;

        public function __construct($desc, $required, $default, $allownull) {
            $this->desc = $desc;
            $this->required = $required;
            $this->default = $default;
            $this->allownull = (bool) $allownull;
        }
    }

    class external_value extends external_description {
        public $type;

        public function __construct($type, $desc = '', $required = VALUE_REQUIRED, $default = null, $allownull = NULL_ALLOWED) {
            parent::__construct($desc, $required, $default, $allownull);
            $this->type = $type;
        }
    }

    class external_single_structure extends external_description {
        public $keys;

        public function __construct(array $keys = [], $desc = '', $required = VALUE_REQUIRED, $default = null, $allownull = NULL_NOT_ALLOWED) {
            parent::__construct($desc, $required, $default, $allownull);
            $this->keys = $keys;
        }
    }

    class external_function_parameters extends external_single_structure {
    }

    class external_multiple_structure extends external_description {
        public $content;

        public function __construct(external_description $content, $desc = '', $required = VALUE_REQUIRED, $default = null, $allownull = NULL_NOT_ALLOWED) {
            parent::__construct($desc, $required, $default, $allownull);
            $this->content = $content;
        }
    }

    class external_warnings extends external_multiple_structure {
        public function __construct() {
            parent::__construct(new external_single_structure([
                'item' => new external_value(PARAM_TEXT, 'item', VALUE_OPTIONAL),
                'itemid' => new external_value(PARAM_INT, 'item id', VALUE_OPTIONAL),
                'warningcode' => new external_value(PARAM_ALPHANUM, 'the warning code'),
                'message' => new external_value(PARAM_RAW, 'untranslated english message to explain the warning')
            ], 'warning'), 'list of warnings', VALUE_OPTIONAL);
        }
    }

    abstract class external_api {
    }
}

namespace core\external {
    use core_external\external_single_structure;
    use core_external\external_value;

    abstract class exporter {
        public static function get_read_structure($required = VALUE_REQUIRED, $default = null) {
            $keys = [];
            foreach (static::define_properties() as $name => $definition) {
                $optional = empty($definition['optional']) ? VALUE_REQUIRED : VALUE_OPTIONAL;
                $keys[$name] = new external_value($definition['type'], $name, $optional, null, NULL_NOT_ALLOWED);
            }
            return new external_single_structure($keys, '', $required, $default);
        }

        protected static function define_properties() {
            return [];
        }
    }
}

namespace {
    class_alias('core_external\external_description', 'external_description');
    class_alias('core_external\external_value', 'external_value');
    class_alias('core_external\external_single_structure', 'external_single_structure');
    class_alias('core_external\external_function_parameters', 'external_function_parameters');
    class_alias('core_external\external_multiple_structure', 'external_multiple_structure');
    class_alias('core_external\external_warnings', 'external_warnings');
    class_alias('core_external\external_api', 'external_api');
}
