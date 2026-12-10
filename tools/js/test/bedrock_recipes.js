/* eslint-env mocha */

const assert = require('assert')
const path = require('path')

const dataRoot = path.resolve(__dirname, '../../../data')
const bedrockPaths = require(path.join(dataRoot, 'dataPaths.json')).bedrock

describe('Bedrock recipes', () => {
  for (const [version, paths] of Object.entries(bedrockPaths)) {
    if (!paths.recipes) continue

    it(`${version} recipes only use its items and the shape they declare`, () => {
      const items = require(path.join(dataRoot, paths.items, 'items.json'))
      const names = new Set(items.map(item => item.name))

      for (const recipe of Object.values(require(path.join(dataRoot, paths.recipes, 'recipes.json')))) {
        const label = `${recipe.type} ${recipe.name} ${JSON.stringify(recipe.output)}`
        for (const ingredient of [...recipe.ingredients, ...recipe.output]) {
          const options = ingredient.tag ? ingredient.items : [ingredient.name]
          assert.ok(options.length > 0, `${label} has a tag without items: ${ingredient.tag}`)
          for (const name of options) assert.ok(names.has(name), `${label} uses an unknown item: ${name}`)
        }
        if (!recipe.input) continue
        const used = recipe.input.flat()
        recipe.ingredients.forEach(({ count }, i) => {
          assert.strictEqual(used.filter(index => index === i + 1).length, count, `${label} has the wrong count of ingredient ${i + 1}`)
        })
      }
    })
  }
})
