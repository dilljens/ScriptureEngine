import { existsSync, readdirSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const root = fileURLToPath(new URL('../', import.meta.url))
const audioDir = join(root, 'data/audio')

// Local clips are PCM 16-bit mono 24kHz: 48,000 bytes per second after the
// 44-byte header. Good enough for a QC label (verified against ffprobe).
function wavSeconds(path) {
  try {
    const size = statSync(path).size
    if (size > 44) return (size - 44) / 48000
  } catch { /* label stays without a duration */ }
  return 0
}

function localClip(folder, stem, kind, label) {
  if (!stem || basename(stem) !== stem) return null
  const path = join(audioDir, folder, `${stem}.wav`)
  if (!existsSync(path)) return null
  const seconds = wavSeconds(path)
  const timed = seconds > 0 ? `${label} · ${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s` : label
  return { label: timed, url: `/api/v1/audio/${kind}/${encodeURIComponent(stem)}` }
}

export function readHebrewMediaInventory() {
  const db = new DatabaseSync(join(root, 'data/memorize.db'), { readOnly: true })
  try {
    const verseDir = join(audioDir, 'verses')
    const verseFiles = new Set(existsSync(verseDir) ? readdirSync(verseDir) : [])
    const chapterRefs = [...new Set([...verseFiles].map(name => name.match(/^([\w-]+\.\d+\.\d+)(?:_(?:shmuelof|cloned))?\.wav$/)?.[1]).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    return db.prepare(`
      SELECT n.id, n.title, n.level, n.category, n.description, l.content_json
      FROM hebrew_nodes n LEFT JOIN hebrew_lessons l ON l.node_id = n.id
      ORDER BY n.level, n.category, n.id
    `).all().map(({ content_json, ...node }) => {
      let lesson = {}
      try { lesson = JSON.parse(content_json) || {} } catch { /* invalid content still appears in the inventory */ }
      const glyph = lesson.hebrew || lesson.glyph || (node.category === 'phrase' ? node.title.split(' — ')[0] : '')
      // ASCII grammar keys aren't pronunciation targets. Include vowel marks.
      const word = typeof glyph === 'string' && /[\u0591-\u05F4]/.test(glyph) ? glyph : ''
      const verse = typeof lesson.verse_example === 'string' ? lesson.verse_example : ''
      const clips = [localClip('words', node.id, 'word', 'Stored lesson clip'),
        localClip('letters', node.id, 'letter', 'Stored letter sound')].filter(Boolean)
      const chapter = node.category === 'reading' && node.id.match(/^read_([a-z0-9]+?)(\d+)$/)
      const examples = Array.isArray(lesson.verse_examples) ? lesson.verse_examples : []
      const refs = [verse, ...examples.map(example => example?.verse_ref)]
      if (chapter) refs.push(...chapterRefs.filter(ref => ref.startsWith(`${chapter[1]}.${chapter[2]}.`)))
      for (const ref of new Set(refs)) {
        if (typeof ref !== 'string' || !/^[a-z0-9_-]+\.\d+\.\d+$/i.test(ref)) continue
        const found = ['_shmuelof', '_cloned', ''].map(suffix => ({ suffix, path: join(verseDir, `${ref}${suffix}.wav`) }))
          .find(({ path }) => verseFiles.has(basename(path)))
        if (!found) continue
        const source = found.suffix === '_shmuelof' ? 'Shmuelof' : found.suffix === '_cloned' ? 'cloned' : 'local file'
        const seconds = wavSeconds(found.path)
        const timed = seconds > 0 ? ` · ${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s` : ''
        clips.push({ label: `Verse · ${ref} · ${source}${timed}`, url: `/api/v1/audio/play/${ref}` })
      }
      return { ...node, word, gloss: lesson.gloss, lemma: lesson.lemma,
        frequency: lesson.ot_token_frequency ?? lesson.frequency ?? 0,
        root: node.category === 'root' ? lesson.root : undefined,
        derivedWords: lesson.derived_words, transliteration: lesson.transliteration,
        respelling: lesson.pronunciation_respelling, mouthHint: lesson.mouth_hint,
        verse, verseHebrew: lesson.verse_hebrew, verseEnglish: lesson.verse_english || lesson.verse_preview, clips }
    })
  } finally { db.close() }
}

// One review entry per dictionary word, not per prefixed surface form.
// כל / ובכל / ולכל share gloss + base lemma 3605: reviewer checks the sense
// once, variants ride along for audio/picture spot-checks. True homographs
// (same spelling, different gloss/lemma) never merge.
function baseLemma(lemma) {
  const match = typeof lemma === 'string' && lemma.match(/(\d+)\s*[ab]?$/)
  return match ? match[1] : ''
}

// Tag a variant's own clips with its surface form so pooled sources stay
// distinguishable (three identical “Stored lesson clip” rows help nobody).
function tagVariantClips(clips, word) {
  if (!word) return clips
  return clips.map(clip => clip.label.includes(word) ? clip
    : { ...clip, label: `${clip.label} · ${word}` })
}

export function collapseWordVariants(lessons) {
  const groups = new Map()
  for (const item of lessons) {
    let key = item.id
    // Group by English sense: כל/ובכל/ולכל and אני/אנכי are the same
    // review entry; variants ride along. Homographs never merge because
    // their glosses differ. Lemma is kept on each variant for the record.
    if (item.category === 'word' && item.gloss) key = `word|${item.gloss.trim().toLowerCase()}`
    if (!groups.has(key)) {
      groups.set(key, { ...item, variantIds: [item.id], variantWords: item.word ? [item.word] : [] })
    } else {
      const primary = groups.get(key)
      if ((item.frequency || 0) > (primary.frequency || 0)) {
        const seen = new Set(item.clips.map(clip => clip.url))
        for (const clip of tagVariantClips(primary.clips, primary.word)) if (!seen.has(clip.url)) item.clips.push(clip)
        groups.set(key, { ...item, variantIds: [...primary.variantIds, item.id],
          variantWords: [...new Set([...primary.variantWords, ...(item.word ? [item.word] : [])])] })
      } else {
        primary.variantIds.push(item.id)
        if (item.word && !primary.variantWords.includes(item.word)) primary.variantWords.push(item.word)
        const seen = new Set(primary.clips.map(clip => clip.url))
        for (const clip of tagVariantClips(item.clips, item.word)) if (!seen.has(clip.url)) primary.clips.push(clip)
      }
    }
  }
  return [...groups.values()]
}
