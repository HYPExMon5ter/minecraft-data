// Writes recipes.json for a Bedrock version, from 1.16.201 on, with the recipes its Dedicated Server sends:
//  * a JSON file with the packets a bedrock-protocol client gets when it joins, { itemstates,
//    creative_content, crafting_data }. itemstates is in start_game, or in item_registry from 1.21.60 on.
//    Set block-network-ids-are-hashes=false in server.properties. The server only sends the chemistry
//    recipes in a world with the Education Edition features on, which are the byte
//    educationFeaturesEnabled of its level.dat.
//  * item_tags.json of https://github.com/pmmp/BedrockData for the version, with the items of each tag
const fs = require('fs')
const path = require('path')

const [version, packetsFile, itemTagsFile] = process.argv.slice(2)
if (!itemTagsFile) {
  console.log('Usage: node extractBedrockRecipes.js <version> <packets.json> <item_tags.json>')
  process.exit(1)
}

const ANY_METADATA = 32767
const dataDir = path.join(__dirname, '../../data')
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const without = name => name.replace(/^minecraft:/, '')

const { itemstates, creative_content: creativeContent, crafting_data: craftingData } = readJson(packetsFile)
const itemTags = readJson(itemTagsFile)
const dataPaths = readJson(path.join(dataDir, 'dataPaths.json')).bedrock
const itemNames = new Set(readJson(path.join(dataDir, dataPaths[version].items, 'items.json')).map(item => item.name))
const nameById = new Map(itemstates.map(({ name, runtime_id: id }) => [id, without(name)]))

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

// Until 1.16.210 the metadata and the count are one value
const sentMetadata = item => item.metadata ?? item.auxiliary_value >> 8
const countOf = item => item.count ?? item.auxiliary_value & 0xff

// Items whose metadata tells items apart, like the planks before 1.20.50
const creativeItems = creativeContent.items.map(entry => entry.item ?? entry)
const allRecipes = craftingData.recipes?.map(({ recipe }) => recipe) ?? Object.values(craftingData).flat()
const craftedItems = allRecipes.flatMap(({ output }) => output ?? [])
const variantItems = new Set()
const firstVariant = new Map()
for (const item of [...creativeItems, ...craftedItems]) {
  const name = nameById.get(item.network_id)
  const variant = `${sentMetadata(item)} ${item.block_runtime_id}`
  if (firstVariant.has(name) && firstVariant.get(name) !== variant) variantItems.add(name)
  firstVariant.set(name, variant)
}

// From 1.16.220 on, the variant of a block is in its block_runtime_id, and its metadata is 0. The states
// of a block have successive ids in the order of their metadata, which has gaps in these blocks.
const metadataGaps = { coral: { from: 5, size: 3 }, coral_block: { from: 5, size: 3 }, wood: { from: 6, size: 2 } }
const blocksByName = new Map(readJson(path.join(dataDir, dataPaths[version].blocks, 'blocks.json')).map(block => [block.name, block]))

function metadataOf (item) {
  const name = nameById.get(item.network_id)
  const metadata = sentMetadata(item)
  if (metadata === ANY_METADATA) return 0
  if (metadata !== 0 || !item.block_runtime_id || !variantItems.has(name)) return metadata
  const index = item.block_runtime_id - firstState(item, name)
  const gap = metadataGaps[name]
  return gap && index >= gap.from ? index + gap.size : index
}

function firstState ({ network_id: id, block_runtime_id: runtimeId }, name) {
  const block = blocksByName.get(name)
  if (block && runtimeId >= block.minStateId && runtimeId <= block.maxStateId) return block.minStateId
  // Some blocks have another name than their item
  return Math.min(...creativeItems.filter(item => item.network_id === id).map(item => item.block_runtime_id))
}

// Items

const named = (name, metadata) => variantItems.has(name) && metadata !== ANY_METADATA ? { name, metadata } : { name }

function tagItem (tag) {
  const fullTag = tag.includes(':') ? tag : `minecraft:${tag}`
  const tagged = [...(itemTags[fullTag] ?? []).map(without), ...(newerTagItems[fullTag] ?? [])]
  return { tag: without(tag), items: [...new Set(tagged)].filter(name => itemNames.has(name)) }
}

// The ingredient in each cell it takes, with null for an empty one
function ingredientCells (ingredient) {
  if (ingredient.type === 'invalid' || ingredient.network_id === 0) return [null]
  return Array(ingredient.count).fill(ingredientItem(ingredient))
}

function ingredientItem (ingredient) {
  const { tag, name, network_id: id, metadata, network_data: networkData } = ingredient
  if (tag) return tagItem(tag)
  if (name) {
    const [, base, suffix] = name.match(/^(\w+:\w+)(?::(\d+))?$/)
    return named(without(base), suffix === undefined ? metadata ?? ANY_METADATA : Number(suffix))
  }
  if (id === undefined) throw new Error(`${version}: unknown ingredient ${JSON.stringify(ingredient)}`)
  return named(nameById.get(id), metadata ?? networkData)
}

function outputItem (item) {
  const output = { name: nameById.get(item.network_id), metadata: metadataOf(item), count: countOf(item) }
  const nbt = (item.extra ?? item).nbt
  if (nbt) output.nbt = nbt
  return output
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
  return { type, name, ingredients, ...(cooking ? {} : { input }), output: output.map(outputItem), ...extra }
}

function shaped ({ recipe_id: id, block, width, height, input, output }) {
  const cells = input.flat().map(ingredient => ingredientCells(ingredient)[0])
  const rows = Array.from({ length: height }, (_, row) => cells.slice(row * width, (row + 1) * width))
  return makeRecipe(block, id, rows, output)
}

function shapeless ({ recipe_id: id, block, input, output }) {
  const type = block === 'crafting_table' ? 'crafting_table_shapeless' : block
  return makeRecipe(type, id, [input.flatMap(ingredientCells)], output)
}

function shulkerBox ({ recipe_id: id, input, output, priority }) {
  return makeRecipe('shulker_box', id, [input.flatMap(ingredientCells)], output, { priority })
}

// These have no id. They are named after their ingredient.
function furnace ({ input_id: id, input_meta: metadata = ANY_METADATA, output, block }) {
  const name = nameById.get(id)
  return makeRecipe(block, `minecraft:${name}`, [[named(name, metadata)]], [output])
}

function smithingTransform ({ recipe_id: id, template, base, addition, result, output, tag, block }) {
  const row = [template, base, addition].filter(Boolean).flatMap(ingredientCells) // the template is from 1.20 on
  return makeRecipe(tag ?? block, id, [row], [result ?? output].flat())
}

// What it makes is its own input with a trim, so it has no output
function smithingTrim ({ recipe_id: id, template, base, input, addition, tag, block }) {
  return makeRecipe(tag ?? block, id, [[template, base ?? input, addition].flatMap(ingredientCells)], [])
}

// The others are for brewing and for recipes that depend on what the items hold
const converters = {
  shaped,
  shaped_chemistry: shaped,
  shapeless,
  shapeless_chemistry: shapeless,
  shulker_box: shulkerBox,
  furnace,
  furnace_with_metadata: furnace,
  smithing_transform: smithingTransform,
  smithing_trim: smithingTrim
}

// From 1.26.40 on there is a list for each type
function * sentRecipes () {
  if (craftingData.recipes) {
    for (const { type, recipe } of craftingData.recipes) yield [type, recipe]
    return
  }
  for (const type of Object.keys(converters)) {
    for (const recipe of craftingData[`${type}_recipes`] ?? []) yield [type, recipe]
  }
}

function unique (recipes) {
  const seen = new Set()
  return recipes.filter(({ type, ingredients, input, output }) => {
    const key = JSON.stringify([type, ingredients, input, output])
    return !seen.has(key) && seen.add(key)
  })
}

const recipes = []
for (const [type, recipe] of sentRecipes()) {
  if (converters[type] && recipe.block !== 'deprecated') recipes.push(converters[type](recipe))
}

for (const { name, ingredients, output } of recipes) {
  const unknown = [...ingredients, ...output].filter(item => item.tag ? item.items.length === 0 : !itemNames.has(item.name))
  if (unknown.length) throw new Error(`${version}: ${name} needs ${unknown.map(itemKey).join(', ')}`)
}

const lines = unique(recipes).map((recipe, i) => `  "${i}": ${JSON.stringify(recipe)}`)
fs.writeFileSync(path.join(dataDir, 'bedrock', version, 'recipes.json'), `{\n${lines.join(',\n')}\n}\n`)
console.log(`${version}: ${lines.length} recipes`)
