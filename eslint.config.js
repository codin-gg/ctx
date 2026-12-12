import neostandard, { plugins } from 'neostandard'

export default [
  ...neostandard(),
  plugins.n.configs['flat/recommended'],
  {
    files: ['test/**/*.js', 'fuzz/**/*.js'],
    settings: {
      node: {
        version: '>=26.0.0'
      }
    }
  }
]
