import React, { useEffect, useState } from 'react'
import { findHebrewCardImage, getHebrewVisual } from '../lib/hebrew-card-media'

const panel = 'my-3 overflow-hidden rounded-lg border border-teal-200 bg-teal-50 text-neutral-800 dark:border-teal-900 dark:bg-teal-950/50 dark:text-neutral-200'
const captionStyle = 'border-t border-teal-200 px-3 py-2 text-center text-xs leading-relaxed dark:border-teal-900'

function Person({ x, y = 71, muted = false, seated = false }) {
  return <g transform={`translate(${x} ${y})`} opacity={muted ? 0.48 : 1}>
    <circle cy="-28" r="8" className="fill-amber-200" />
    <path d={seated ? 'M0-19 V5 H17 V25 M0-14 L14-5' : 'M0-19 V8 M-12-5 L0-12 12-4 M-11 25 L0 8 11 25'} />
  </g>
}

function Arrow({ x, y, toX, toY, muted = false }) {
  const angle = Math.atan2(toY - y, toX - x) * 180 / Math.PI
  return <g opacity={muted ? 0.45 : 1}>
    <path d={`M${x} ${y} L${toX} ${toY}`} />
    <path d="M-7 -6 L0 0 -7 6" transform={`translate(${toX} ${toY}) rotate(${angle})`} />
  </g>
}

const item = (x, y) => <rect x={x - 8} y={y - 8} width="16" height="16" rx="3" className="fill-amber-200" />
const speech = <path d="M79 29 H112 Q119 29 119 36 V48 Q119 55 112 55 H96 L81 65 V55 H79 Q72 55 72 48 V36 Q72 29 79 29 Z M82 42 H109" className="fill-white dark:fill-teal-950" />
const door = <path d="M124 96 V31 H161 V96 M159 34 L142 44 V94 L159 96 M150 67 H151" />
const writing = <g><path d="M47 31 H121 L112 92 H38 Z M53 46 H101 M50 58 H88 M47 70 H74" className="fill-white dark:fill-teal-950" /><path d="M96 75 L132 39 140 47 104 83 92 87 Z" className="fill-amber-200" /></g>

function Scene({ scene }) {
  let body
  switch (scene) {
    case 'write': body = writing; break
    case 'speak':
    case 'hear': body = <><Person x={51} /><Person x={143} muted={scene === 'speak'} />{speech}{scene === 'hear' && <Arrow x={115} y={68} toX={131} toY={68} />}</>; break
    case 'see': body = <><Person x={47} /><path d="M60 44 L131 63 M60 51 L131 77" strokeDasharray="4 6" />{item(143, 70)}</>; break
    case 'give':
    case 'take': body = <><Person x={45} /><Person x={145} />{item(scene === 'give' ? 74 : 123, 49)}<Arrow x={scene === 'give' ? 68 : 124} y={75} toX={scene === 'give' ? 123 : 68} toY={75} /></>; break
    case 'send': body = <><Person x={43} /><rect x="65" y="42" width="32" height="22" rx="2" className="fill-amber-200" /><path d="M66 44 L81 55 96 44" /><Arrow x={71} y={79} toX={150} toY={79} /></>; break
    case 'walk': body = <><Person x={48} /><path d="M73 90 L131 80" strokeDasharray="6 8" /><Arrow x={86} y={62} toX={146} toY={62} /></>; break
    case 'into':
    case 'out': body = <>{door}<Person x={44} /><Arrow x={scene === 'into' ? 68 : 124} y={68} toX={scene === 'into' ? 124 : 68} toY={68} /></>; break
    case 'return': body = <><path d="M46 67 C46 34 79 29 104 30 C156 30 167 82 120 86 H73" /><path d="M82 76 L71 86 82 96" />{item(47, 75)}</>; break
    case 'up':
    case 'down': body = <><path d="M35 94 H76 V78 H101 V61 H126 V47 H159" /><Arrow x={scene === 'up' ? 46 : 142} y={scene === 'up' ? 75 : 31} toX={scene === 'up' ? 142 : 46} toY={scene === 'up' ? 31 : 75} /></>; break
    case 'sit':
    case 'rise': body = <><path d="M40 77 H73 M44 77 V97 M70 77 V97" /><Person x={53} seated /><Person x={138} muted={scene === 'sit'} />{scene === 'rise' && <Arrow x={84} y={75} toX={114} toY={52} />}</>; break
    case 'guard': body = <>{door}<Person x={73} /><path d="M96 42 L108 47 V60 Q105 69 96 74 Q87 69 84 60 V47 Z" className="fill-amber-200" /></>; break
    case 'eat': body = <><Person x={67} /><path d="M111 62 L132 48 M128 42 L139 49 M133 38 L144 45" /><Arrow x={107} y={59} toX={83} toY={50} />{item(135, 68)}</>; break
    case 'object': body = <><Person x={44} /><Arrow x={67} y={64} toX={132} toY={64} />{item(145, 64)}<path d="M128 45 H162 V83 H128 Z" strokeDasharray="3 5" /></>; break
    case 'over':
    case 'under': body = <><path d="M55 59 H141 M63 59 V97 M133 59 V97" />{item(98, scene === 'over' ? 49 : 78)}</>; break
    case 'toward':
    case 'from': body = <>{item(139, 62)}<Arrow x={scene === 'toward' ? 43 : 121} y={62} toX={scene === 'toward' ? 121 : 43} toY={62} /></>; break
    case 'with': body = <><Person x={76} /><Person x={118} /><path d="M55 94 V100 H139 V94" /></>; break
    case 'before':
    case 'after':
    case 'cause': body = <><Arrow x={35} y={73} toX={161} toY={73} />{item(scene === 'after' ? 132 : 64, 53)}<circle cx={scene === 'after' ? 64 : 132} cy="53" r="8" />{scene === 'cause' && <Arrow x={79} y={53} toX={115} toY={53} />}</>; break
    case 'not': body = <><Person x={96} muted /><circle cx="96" cy="61" r="42" className="stroke-red-700 dark:stroke-red-300" /><path d="M66 32 L126 91" className="stroke-red-700 dark:stroke-red-300" /></>; break
    case 'empty': body = <rect x="53" y="33" width="92" height="58" rx="12" strokeDasharray="4 6" />; break
    case 'all': body = <><rect x="43" y="35" width="112" height="56" rx="12" />{item(68, 63)}{item(99, 63)}{item(130, 63)}</>; break
    case 'if':
    case 'or': body = <><path d="M68 62 L48 44 28 62 48 80 Z M68 62 H94" /><Arrow x={94} y={62} toX={140} toY={38} /><Arrow x={94} y={62} toX={140} toY={85} />{item(154, 36)}<circle cx="154" cy="87" r="8" /></>; break
    case 'crown': body = <><path d="M122 48 V96 M122 64 H148 M148 64 V96 M132 96 V80" /><Person x={104} y={78} seated />
      <path d="M82 40 V28 L91 35 L96 24 L101 35 L110 28 V40 Z" className="fill-amber-200" />
      <circle cx="91" cy="25" r="2.5" className="fill-amber-200" /><circle cx="101" cy="25" r="2.5" className="fill-amber-200" /></>; break
    case 'coronation': body = <><path d="M84 30 V20 L91 26 L98 16 L105 26 L112 20 V30 Z" className="fill-amber-200" />
      <path d="M98 36 V50" strokeDasharray="4 4" /><path d="M93 46 L98 52 103 46" /><Person x={98} y={80} /></>; break
    case 'kingdom': body = <><path d="M48 96 V46 H64 V54 H76 V46 H92 V54 H104 V46 H120 V54 H132 V46 H148 V96 M48 96 H148" />
      <path d="M83 96 V74 Q98 60 113 74 V96" /><path d="M98 62 V30 M98 30 H124 L117 36 L124 42 H98" /></>; break
    case 'relative': body = <><Person x={53} /><path d="M77 62 H104 M104 26 H157 V99 H104 Z M117 43 H144 M117 57 H144 M117 72 H136" /><circle cx="53" cy="43" r="14" strokeDasharray="3 4" /></>; break
    case 'i':
    case 'we':
    case 'you':
    case 'you-plural':
    case 'they': {
      const group = ['we', 'you-plural', 'they'].includes(scene)
      const speaker = scene === 'i' || scene === 'we'
      body = <><Person x={43} muted={!speaker} />
        {group && <Person x={scene === 'we' ? 82 : 121} />}
        <Person x={scene === 'you-plural' || scene === 'they' ? 154 : 140} muted={speaker} />
        {speaker ? <path d={scene === 'i' ? 'M28 91 V99 H58 V91' : 'M28 91 V99 H99 V91'} />
          : <path d={group ? 'M105 92 V100 H171 V92' : 'M123 92 V100 H157 V92'} />}
        {scene === 'i' && <Arrow x={71} y={52} toX={52} toY={60} />}
        {scene.startsWith('you') && <Arrow x={61} y={63} toX={scene === 'you' ? 118 : 102} toY={63} />}
        {scene === 'they' && <path d="M62 25 H88 Q93 25 93 30 V43 Q93 48 88 48 H74 L62 56 V48 Q57 48 57 43 V30 Q57 25 62 25 Z M64 36 H84" />}
      </>; break
    }
    case 'near':
    case 'far': body = <><Person x={42} />{item(scene === 'near' ? 88 : 156, 63)}<Arrow x={61} y={63} toX={scene === 'near' ? 76 : 141} toY={63} /></>; break
    case 'who':
    case 'what':
    case 'why': body = <><rect x="41" y="27" width="55" height="68" rx="10" strokeDasharray="4 5" />
      <text x="69" y="75" textAnchor="middle" stroke="none" className="fill-teal-900 text-4xl font-semibold dark:fill-teal-200">?</text>
      {scene === 'who' ? <Person x={143} muted /> : scene === 'what' ? item(143, 61)
        : <><Arrow x={101} y={62} toX={129} toY={62} />{item(145, 62)}</>}
    </>; break
    default: return null
  }
  return <svg viewBox="0 0 196 121" aria-hidden="true" className="mx-auto block h-28 w-full max-w-64 fill-none stroke-teal-900 dark:stroke-teal-200" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M20 105 H176" opacity=".22" />{body}
  </svg>
}

function WordPicture({ word, gloss, image, allowLookup, onImageError }) {
  const [result, setResult] = useState(null)
  const [failed, setFailed] = useState(null)
  useEffect(() => {
    if (image || !allowLookup || !word) return
    let current = true
    findHebrewCardImage(word).then(picture => {
      if (current) setResult({ word, picture })
    })
    return () => { current = false }
  }, [word, image, allowLookup])

  const picture = image || (result?.word === word ? result?.picture : null)
  if (!picture || failed === picture.image_url) return null
  return <figure className={panel} aria-label="Word picture">
    <img src={picture.image_url} alt={`Illustration for ${gloss || word}`} loading="lazy" decoding="async"
      className="h-32 w-full object-contain sm:h-40" onError={() => { setFailed(picture.image_url); onImageError?.() }} />
    {picture.attribution && <figcaption className={captionStyle}>{picture.attribution}</figcaption>}
  </figure>
}

// One thumbnail per related form, when the image catalog has it: the מלך
// family shows the King Arthur painting under מֶלֶךְ, text elsewhere.
function FormThumb({ word, gloss }) {
  const [src, setSrc] = useState(null)
  useEffect(() => {
    if (!word) return
    let current = true
    findHebrewCardImage(word).then(picture => {
      if (current && picture) setSrc(picture.image_url)
    })
    return () => { current = false }
  }, [word])
  if (!src) return null
  return <img src={src} alt={`Illustration for ${gloss || word}`} loading="lazy" decoding="async"
    className="mx-auto mt-1 h-16 w-full rounded object-contain" onError={() => setSrc(null)} />
}

// Mount on the answer side only. Curated diagrams are never picture-mode stimuli.
export default function HebrewCardVisual({ word, gloss, nodeId, root, derivedWords, image, allowLookup = true, onImageError }) {
  const visual = getHebrewVisual({ word, gloss, nodeId, root, derivedWords })
  if (visual?.kind === 'scene') return <figure className={panel} aria-label="Meaning illustration">
    <Scene scene={visual.scene} /><figcaption className={captionStyle}>{visual.caption}</figcaption>
  </figure>
  if (visual?.kind === 'root') return <figure className={panel} aria-label="Root family diagram">
    <div className="px-3 pt-2 pb-3 text-center">
      <div className="text-xs font-semibold">Shared root</div>
      <bdi className="font-hebrew-biblical text-2xl" lang="he" dir="rtl">{visual.root}</bdi>
      <div aria-hidden="true" className="mx-auto h-3 w-px bg-teal-600 dark:bg-teal-400" />
      <ul className="m-0 grid list-none grid-cols-2 gap-2 border-t border-teal-600 p-0 pt-2 dark:border-teal-400">
        {visual.forms.map(({ word: form, gloss: meaning }, i) => <li key={`${i}-${form}`} className="rounded bg-white/70 px-2 pb-1 dark:bg-neutral-900/60">
          <bdi className="block font-hebrew-biblical text-lg" lang="he" dir="rtl">{form}</bdi><span className="text-xs">{meaning}</span>
          <FormThumb word={form} gloss={meaning} />
        </li>)}
      </ul>
    </div>
    <figcaption className={captionStyle}>Related words share consonants, but their forms and meanings differ.</figcaption>
  </figure>
  if (visual?.kind === 'comparison') {
    const [from, fromGloss, to, toGloss, note] = visual.example
    return <figure className={panel} aria-label="Form comparison">
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 p-3 text-center">
        <div><bdi className="block font-hebrew-biblical text-lg" lang="he" dir="rtl">{from}</bdi><span className="text-xs">{fromGloss}</span></div>
        <span aria-hidden="true">↔</span>
        <div><bdi className="block font-hebrew-biblical text-lg" lang="he" dir="rtl">{to}</bdi><span className="text-xs">{toGloss}</span></div>
      </div><figcaption className={captionStyle}>{note}</figcaption>
    </figure>
  }
  return <WordPicture word={word} gloss={gloss} image={image} allowLookup={allowLookup} onImageError={onImageError} />
}
