import typescriptEslint from "typescript-eslint";

const bannedProcessModules = [
    {
        name: "child_process",
        message: "Do not spawn processes in the extension; use warden-core in process.",
    },
    {
        name: "node:child_process",
        message: "Do not spawn processes in the extension; use warden-core in process.",
    },
    {
        name: "cross-spawn",
        message: "Do not spawn processes in the extension; use warden-core in process.",
    },
];

const bannedModulePattern = "^(node:)?child_process$|^cross-spawn$";

export default [{
    files: ["**/*.ts"],
}, {
    plugins: {
        "@typescript-eslint": typescriptEslint.plugin,
    },

    languageOptions: {
        parser: typescriptEslint.parser,
        ecmaVersion: 2022,
        sourceType: "module",
    },

    rules: {
        "@typescript-eslint/naming-convention": ["warn", {
            selector: "import",
            format: ["camelCase", "PascalCase"],
        }],

        curly: "warn",
        eqeqeq: "warn",
        "no-throw-literal": "warn",
        semi: "warn",
    },
}, {
    files: ["src/**/*.ts"],
    ignores: ["src/test/**"],
    rules: {
        "no-restricted-imports": ["error", {
            paths: bannedProcessModules,
        }],
        "no-restricted-syntax": ["error", {
            selector: `CallExpression[callee.name='require'] > Literal[value=/${bannedModulePattern}/]`,
            message: "Do not require child_process or cross-spawn in the extension; use warden-core in process.",
        }, {
            selector: `ImportExpression > Literal[value=/${bannedModulePattern}/]`,
            message: "Do not dynamically import child_process or cross-spawn in the extension; use warden-core in process.",
        }],
    },
}];
