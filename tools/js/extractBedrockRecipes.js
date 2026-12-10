// Writes recipes.json for a Bedrock version, from 1.16.201 on. It takes two sources:
//  * behavior_packs of that version's Bedrock Dedicated Server, with the recipes as the game defines them
//  * a checkout of https://github.com/pmmp/BedrockData, with the recipes a server sends. Those add the
//    ones the game builds in code (dyeing beds, shulker boxes...), but not every version has a tag, and
//    the recipes of the tags before 1.19.70 are the 1.16 ones.
// For a version without a tag, give the nearest version that has recipes.json and its behavior_packs:
// the difference between the two versions' packs is applied to it.
const fs = require('fs')
const path = require('path')
const nbt = require('prismarine-nbt')

const [version, packsDir, bedrockDataDir, baseVersion, basePacksDir] = process.argv.slice(2)
if (!bedrockDataDir || (baseVersion && !basePacksDir)) {
  console.log('Usage: node extractBedrockRecipes.js <version> <behavior_packs> <BedrockData> [<base version> <base behavior_packs>]')
  process.exit(1)
}

const ANY_METADATA = 32767
const dataDir = path.join(__dirname, '../../data/bedrock')
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const bedrockData = file => readJson(path.join(bedrockDataDir, file))
const optional = (file, fallback) => fs.existsSync(path.join(bedrockDataDir, file)) ? bedrockData(file) : fallback
const without = name => name.replace(/^minecraft:/, '')

const dataPaths = readJson(path.join(__dirname, '../../data/dataPaths.json')).bedrock
const itemNames = new Set(readJson(path.join(__dirname, '../../data', dataPaths[version].items, 'items.json')).map(item => item.name))
const itemTags = optional('item_tags.json', {})

// Items newer than BedrockData's last version, 1.26.30. The shelf mushroom has its tag in 1.26.50's
// behavior pack, and the other mushrooms are the ones the tag replaced in the recipes. Poplar is the
// wood 1.26.50 adds, in the tags every other wood is in.
const newerTagItems = {
  'minecraft:mushrooms_for_stew': ['brown_mushroom', 'red_mushroom', 'shelf_mushroom'],
  'minecraft:planks': ['poplar_planks'],
  'minecraft:logs': ['poplar_log', 'poplar_wood', 'stripped_poplar_log', 'stripped_poplar_wood'],
  'minecraft:logs_that_burn': ['poplar_log', 'poplar_wood', 'stripped_poplar_log', 'stripped_poplar_wood'],
  'minecraft:wooden_slabs': ['poplar_slab']
}

// Items whose metadata tells items apart, like the planks before 1.20.50. Other blocks have metadata too
// (the way a piston faces), which says nothing about the item.
const variantItems = new Set()
const creativeItems = optional('creativeitems.json', null) ??
  ['construction', 'equipment', 'items', 'nature'].flatMap(tab => bedrockData(`creative/${tab}.json`).flatMap(group => group.items))
const firstVariant = new Map()
for (const item of creativeItems) {
  const name = item.name ?? item
  const variant = `${item.meta ?? 0} ${item.block_states ?? ''}`
  if (firstVariant.has(name) && firstVariant.get(name) !== variant) variantItems.add(without(name))
  firstVariant.set(name, variant)
}

// Item names

const upgrades = bedrockData('r16_to_current_item_map.json')

// The current name and metadata of an item in a recipe of the behavior packs, which may be older
function packItem (item) {
  if (Array.isArray(item)) item = item[0]
  if (typeof item === 'string') item = { item }
  if (item.tag) return tagItem(item.tag)
  const [, id, suffix] = item.item.match(/^((?:\w+:)?\w+)(?::(\d+))?$/)
  const name = id.includes(':') ? id : `minecraft:${id}`
  const data = item.data ?? (suffix === undefined ? undefined : Number(suffix))
  const flattened = upgrades.complex[name]?.[data ?? 0]
  if (flattened) return { name: without(flattened) }
  const current = without(upgrades.simple[name] ?? name)
  if (data === undefined || data === ANY_METADATA) return { name: current }
  return variantItems.has(current) ? { name: current, metadata: data } : { name: current }
}

function sentItem (item) {
  if (typeof item === 'string') item = { name: item }
  if (item.tag) return tagItem(item.tag)
  const name = without(item.name)
  if (item.meta === ANY_METADATA) return { name }
  const metadata = item.meta ?? blockMetadata(item)
  return variantItems.has(name) ? { name, metadata } : { name }
}

function tagItem (tag) {
  const tagged = [...(itemTags[tag] ?? []).map(without), ...(newerTagItems[tag] ?? [])]
  const items = [...new Set(tagged)].filter(name => itemNames.has(name))
  return { tag: without(tag), items }
}

// The metadata of a block state, which BedrockData keeps in the order of the block palette
let blockMetadataByState
function blockMetadata ({ name, block_states: states }) {
  if (!states) return 0
  blockMetadataByState ??= readBlockMetadata()
  const { data } = nbt.protos.little.parsePacketBuffer('nbt', Buffer.from(states, 'base64'))
  const metadata = blockMetadataByState.get(stateKey(name, data.value))
  if (metadata === undefined) throw new Error(`Unknown state of ${name}: ${JSON.stringify(data.value)}`)
  return metadata
}

function stateKey (name, states) {
  return name + JSON.stringify(Object.keys(states).sort().map(key => [key, states[key].value]))
}

function readBlockMetadata () {
  const palette = fs.readFileSync(path.join(bedrockDataDir, 'canonical_block_states.nbt'))
  const byState = new Map()
  let offset = 0
  for (const metadata of bedrockData('block_state_meta_map.json')) {
    const { data, metadata: { size } } = nbt.protos.littleVarint.parsePacketBuffer('nbt', palette, offset)
    byState.set(stateKey(data.value.name.value, data.value.states.value), metadata)
    offset += size
  }
  return byState
}

// Recipes

const itemKey = ({ name, tag, metadata }) => `${tag ? '#' + tag : name}:${metadata ?? ''}`

// rows of items, with null where there is none
function makeRecipe (type, name, rows, output, extra) {
  const ingredients = []
  const indexes = new Map()
  const input = rows.map(row => row.map(item => {
    if (!item) return 0
    const key = itemKey(item)
    if (!indexes.has(key)) indexes.set(key, ingredients.push({ ...item, count: 0 }))
    ingredients[indexes.get(key) - 1].count++
    return indexes.get(key)
  }))
  const cooking = ['furnace', 'blast_furnace', 'smoker', 'campfire', 'soul_campfire'].includes(type)
  return { type, name, ingredients, ...(cooking ? {} : { input }), output, ...extra }
}

const repeat = (item, count = 1) => Array(count).fill(item)

// Recipes are the same when they make the same item from the same ones; the rest is left out because
// the packs and the server do not write it alike
function recipeKey ({ type, ingredients, input, output }) {
  const cells = (input ?? [[1]]).map(row => row.map(index => index === 0 ? '' : itemKey(ingredients[index - 1])))
  const shape = type === 'crafting_table' ? cells : cells.flat().sort()
  return JSON.stringify([type, shape, output.map(item => [item.name, item.count])])
}

const recipeTypes = {
  shaped: block => block,
  shapeless: block => block === 'crafting_table' ? 'crafting_table_shapeless' : block
}

// The server's recipes

function readSentRecipes () {
  const recipes = []
  const output = item => {
    const { name, metadata = 0 } = sentItem(item)
    const out = { name, metadata, count: item.count ?? 1 }
    if (item.nbt) out.nbt = { version: 1, nbt: nbt.protos.little.parsePacketBuffer('nbt', Buffer.from(item.nbt, 'base64')).data }
    return out
  }
  for (const file of fs.readdirSync(path.join(bedrockDataDir, 'recipes'))) {
    const kind = path.basename(file, '.json')
    if (/^potion|hardcoded/.test(kind)) continue
    for (const recipe of bedrockData(`recipes/${file}`)) {
      if (recipe.block === 'deprecated') continue
      if (kind.startsWith('shaped')) {
        const rows = recipe.shape.map(row => [...row].map(key => key === ' ' ? null : sentItem(recipe.input[key])))
        recipes.push(makeRecipe(recipeTypes.shaped(recipe.block), null, rows, recipe.output.map(output)))
      } else if (kind.startsWith('smithing')) {
        const row = [recipe.template, recipe.input, recipe.addition].filter(Boolean).map(sentItem)
        recipes.push(makeRecipe(recipe.block, null, [row], recipe.output ? [output(recipe.output)] : []))
      } else {
        const row = [recipe.input].flat().flatMap(item => repeat(sentItem(item), item.count))
        const shulkerBox = kind === 'shapeless_shulker_box'
        const type = shulkerBox ? 'shulker_box' : recipeTypes.shapeless(recipe.block)
        recipes.push(makeRecipe(type, null, [row], [recipe.output].flat().map(output), shulkerBox ? { priority: recipe.priority } : {}))
      }
    }
  }
  return recipes
}

// The behavior packs' recipes

// Newer servers have a file with all the recipes of a pack: a 16 byte header with the number of recipes,
// 256 bytes for each with its name and where its text is, and the texts
function readArchive (buffer) {
  const count = buffer.readUInt32LE(8)
  const start = 16 + count * 256
  return Array.from({ length: count }, (_, i) => {
    const entry = 16 + i * 256 + 248
    const offset = start + buffer.readUInt32LE(entry)
    return buffer.toString('utf8', offset, offset + buffer.readUInt32LE(entry + 4))
  })
}

function readPackFiles (pack) {
  const archive = path.join(pack, '__brarchive/recipes.brarchive')
  if (fs.existsSync(archive)) return readArchive(fs.readFileSync(archive))
  const folder = path.join(pack, 'recipes')
  if (!fs.existsSync(folder)) return []
  return fs.readdirSync(folder).map(file => fs.readFileSync(path.join(folder, file), 'utf8'))
}

// The recipes of a server by id. The packs of later versions replace the recipes of earlier ones.
function readPacks (dir) {
  const packs = fs.readdirSync(dir).map(pack => pack.match(/^(vanilla|chemistry)(?:_([\d.]+))?$/)).filter(Boolean)
  packs.sort((a, b) => (a[2] ?? '0').localeCompare(b[2] ?? '0', 'en', { numeric: true }))
  const recipes = new Map()
  for (const [pack] of packs) {
    for (const text of readPackFiles(path.join(dir, pack))) {
      const file = parseWithComments(text)
      const type = Object.keys(file).find(key => key.startsWith('minecraft:recipe_'))
      const recipe = file[type]
      recipes.set(recipe.description.identifier, { type: type.replace('minecraft:recipe_', ''), recipe })
    }
  }
  return recipes
}

function parseWithComments (text) {
  return JSON.parse(text.replace(/^\uFEFF/, '').replace(/"(?:\\.|[^"\\])*"|\/\/.*|\/\*[^]*?\*\//g, match => match[0] === '"' ? match : ''))
}

function packRecipes (id, { type, recipe }) {
  const output = item => {
    if (Array.isArray(item)) item = item[0]
    const { name, metadata = 0 } = packItem(item)
    return { name, metadata, count: item.count ?? 1 }
  }
  const convert = {
    shaped: () => {
      const width = Math.max(...recipe.pattern.map(row => row.length))
      const rows = recipe.pattern.map(row => [...row.padEnd(width)].map(key => key === ' ' ? null : packItem(recipe.key[key])))
      return block => makeRecipe(recipeTypes.shaped(block), id, rows, [recipe.result].flat().map(output))
    },
    shapeless: () => {
      const row = recipe.ingredients.flatMap(item => repeat(packItem(item), item.count))
      return block => makeRecipe(recipeTypes.shapeless(block), id, [row], [recipe.result].flat().map(output))
    },
    furnace: () => block => makeRecipe(block, id, [[packItem(recipe.input)]], [output(recipe.output)]),
    smithing_transform: () => {
      const row = [recipe.template, recipe.base, recipe.addition].filter(Boolean).map(packItem)
      return block => makeRecipe(block, id, [row], [output(recipe.result)])
    },
    smithing_trim: () => {
      const row = [recipe.template, recipe.base, recipe.addition].map(packItem)
      return block => makeRecipe(block, id, [row], [])
    }
  }[type]
  // The others are for the brewing stand and the material reducer
  if (!convert || recipe.tags.includes('deprecated')) return []
  return recipe.tags.map(convert())
}

// Output

function nameSentRecipes (recipes) {
  const names = new Map()
  for (const [id, entry] of readPacks(packsDir)) {
    for (const recipe of packRecipes(id, entry)) names.set(recipeKey(recipe), id)
  }
  for (const recipe of recipes) recipe.name = names.get(recipeKey(recipe)) ?? null
  return recipes
}

function updateBaseRecipes () {
  const base = Object.values(readJson(path.join(dataDir, baseVersion, 'recipes.json')))
  const [before, after] = [basePacksDir, packsDir].map(dir => {
    const byId = new Map()
    for (const [id, entry] of readPacks(dir)) {
      const recipes = packRecipes(id, entry)
      if (recipes.length) byId.set(id, recipes)
    }
    return byId
  })
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const changed = new Set([...before.keys(), ...after.keys()].filter(id => !same(before.get(id), after.get(id))))
  // Up to 1.19.10 a smelting recipe has the name of its ingredient, which can be another recipe's id
  const replaces = (id, recipe) => id === recipe.name && before.get(id)?.some(({ type }) => type === recipe.type)
  for (const id of changed) {
    if (before.has(id) && !base.some(recipe => replaces(id, recipe))) console.warn(`${version}: ${id} is not in ${baseVersion}`)
  }
  const kept = base.filter(recipe => !(changed.has(recipe.name) && replaces(recipe.name, recipe)))
  return kept.concat([...changed].flatMap(id => after.get(id) ?? []))
}

function unique (recipes) {
  const seen = new Set()
  return recipes.filter(({ type, ingredients, input, output }) => {
    const key = JSON.stringify([type, ingredients, input, output])
    return !seen.has(key) && seen.add(key)
  })
}

function usable ({ name, ingredients, output }) {
  const missing = [...ingredients, ...output].filter(item => item.tag ? item.items.length === 0 : !itemNames.has(item.name))
  if (missing.length) console.warn(`${version}: ${name} needs ${missing.map(itemKey).join(', ')}`)
  return missing.length === 0
}

const all = unique(baseVersion ? updateBaseRecipes() : nameSentRecipes(readSentRecipes()))
const recipes = all.filter(usable)
const lines = recipes.map((recipe, i) => `  "${i}": ${JSON.stringify(recipe)}`)
fs.writeFileSync(path.join(dataDir, version, 'recipes.json'), `{\n${lines.join(',\n')}\n}\n`)
console.log(`${version}: ${recipes.length} recipes, ${recipes.filter(recipe => recipe.name === null).length} of them without a name`)
