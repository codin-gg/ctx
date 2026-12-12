import neostandard, { plugins, resolveIgnoresFromGitignore } from 'neostandard'

export default [
  {
    ignores: [
      'node_modules/**',
      '**/node_modules/**'
    ]
  },
  ...neostandard({
    ignores: resolveIgnoresFromGitignore()
  }),
  plugins.n.configs['flat/recommended'],
  {
    rules: {
      'n/no-unsupported-features/node-builtins': ['error', {
        ignores: ['test', 'test.describe']
      }]
    }
  }
]
