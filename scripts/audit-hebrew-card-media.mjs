#!/usr/bin/env node
// Read-only audit of curriculum illustration coverage (Node 22.13+).
// Run from any directory: node scripts/audit-hebrew-card-media.mjs [--missing]
// Counts ready local catalog assets, not remote URLs or Anki imports.
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { getHebrewVisual, imageHeadword, isReviewedCatalogImage } from '../frontend/src/lib/hebrew-card-media.js'
import { readHebrewMediaInventory } from './hebrew-media-inventory.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const db = new DatabaseSync(join(root, 'data/processed/scripture.db'), { readOnly: true })
const availableImages = new Set(db.prepare('SELECT word_hebrew, image_url FROM word_images').all()
  .filter(({ image_url }) => image_url.startsWith('/images/words/') &&
    existsSync(join(root, 'data/images/words', basename(image_url))))
  .map(({ word_hebrew }) => word_hebrew))
db.close()
const byCategory = {}
const missing = []
const unverified = []
const included = new Set(['word', 'root', 'verb', 'noun', 'phrase', 'grammar', 'syntax'])
for (const { id, title, category, word, gloss, root, derivedWords } of readHebrewMediaInventory()) {
  if (!included.has(category)) continue
  const counted = byCategory[category] ??= {
    authored: 0, reviewedCatalog: 0, unverifiedCatalog: 0, missing: 0,
  }
  if (getHebrewVisual({ nodeId: id, word, gloss, root, derivedWords })) counted.authored++
  else if (category === 'word' && (availableImages.has(word) || availableImages.has(imageHeadword(word)))) {
    if (isReviewedCatalogImage(word, gloss)) counted.reviewedCatalog++
    else {
      counted.unverifiedCatalog++
      unverified.push({ id, title, category, word, gloss })
    }
  } else {
    counted.missing++
    missing.push({ id, title, category, word, gloss })
  }
}
console.table(byCategory)
if (process.argv.includes('--missing')) console.log(JSON.stringify(missing, null, 2))
if (process.argv.includes('--unverified')) console.log(JSON.stringify(unverified, null, 2))
