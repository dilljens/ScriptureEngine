import React, { useEffect, useState } from 'react'
import { findHebrewCardImage, getHebrewVisual, isReviewedCatalogImage } from '../lib/hebrew-card-media'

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

// Small, lazy pronunciation control for a comparison form. It resolves the
// same /hebrew/audio endpoint as the lesson player and stays quiet if the
// generated clip is absent on this machine.
function SpeakButton({ word }) {
  const [state, setState] = useState('idle')
  const play = async (event) => {
    event.stopPropagation()
    if (state === 'loading') return
    setState('loading')
    try {
      const response = await fetch(`/api/v1/hebrew/audio/${encodeURIComponent(word)}`)
      const payload = await response.json()
      if (!audioOk(response, payload)) { setState('missing'); return }
      const audio = new Audio(payload.data.audio_url)
      audio.onended = () => setState('idle')
      audio.onerror = () => setState('missing')
      await audio.play()
      setState('playing')
    } catch {
      setState('missing')
    }
  }
  if (state === 'missing') {
    return <span role="status" title={`No recording available for ${word}`} aria-label={`No recording available for ${word}`} className="text-xs opacity-50">🔇</span>
  }
  return <button type="button" onClick={play}
    aria-label={`Play ${word}`} title={`Hear ${word}`}
    className="ml-1 inline-flex align-middle rounded p-0.5 text-sm leading-none hover:bg-teal-100 dark:hover:bg-teal-900/40 cursor-pointer">
    {state === 'loading' || state === 'playing' ? '🔊' : '🔈'}
  </button>
}

function audioOk(response, payload) {
  return response.ok && payload?.ok && payload?.data?.audio_url
}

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
    case 'family': body = <><Person x={48} /><Person x={148} /><Person x={98} y={87} /><path d="M70 93 H126" opacity=".4" /></>; break
    case 'person': body = <><Person x={98} /><path d="M70 100 H126" opacity=".4" /></>; break
    case 'group': body = <><Person x={42} /><Person x={98} /><Person x={154} /><path d="M28 100 H168" opacity=".4" /></>; break
    case 'house': body = <><path d="M43 57 L98 26 153 57 V100 H43 Z M84 100 V71 H112 V100 M59 67 H73 V81 H59 Z" /><path d="M98 26 V15" /></>; break
    case 'city': body = <><path d="M28 100 V68 H55 V100 M55 100 V50 H82 V100 M82 100 V79 H108 V100 M108 100 V42 H136 V100 M136 100 V62 H168 V100 M20 100 H176" /><path d="M118 54 H126 M118 65 H126 M120 82 V91 M67 62 V70" /></>; break
    case 'road': body = <><path d="M63 110 C72 82 78 66 93 49 C111 29 142 22 178 24" strokeDasharray="7 7" /><Arrow x={105} y={56} toX={148} toY={33} /></>; break
    case 'hand': body = <><path d="M66 98 V62 Q66 55 72 55 Q78 55 78 62 V47 Q78 40 84 40 Q90 40 90 47 V57 M90 57 V42 Q90 35 96 35 Q102 35 102 42 V58 M102 58 V46 Q102 39 108 39 Q114 39 114 46 V76 L120 67 Q125 60 130 64 Q134 68 129 76 L114 96 Q110 101 101 101 H78 Q66 99 66 98 Z" /></>; break
    case 'eye': body = <><path d="M49 62 Q98 27 147 62 Q98 97 49 62 Z" /><circle cx="98" cy="62" r="14" /><circle cx="98" cy="62" r="4" className="fill-amber-200" /></>; break
    case 'ear': body = <><path d="M77 43 Q109 26 127 53 Q140 78 111 89 Q98 96 95 106 M85 52 Q111 44 117 63 Q119 79 101 83" /></>; break
    case 'mouth': body = <><path d="M53 62 Q77 44 98 55 Q119 44 143 62 Q119 85 98 78 Q77 85 53 62 Z M98 55 V78" /></>; break
    case 'heart': body = <><path d="M98 99 C56 72 42 49 62 33 C78 22 96 32 98 46 C100 32 118 22 134 33 C154 49 140 72 98 99 Z" className="fill-red-100 dark:fill-red-950/40" /><path d="M70 52 Q78 44 88 47" opacity=".55" /></>; break
    case 'water': body = <><path d="M32 55 Q53 37 74 55 T116 55 T158 55 M32 73 Q53 55 74 73 T116 73 T158 73 M32 91 Q53 73 74 91 T116 91 T158 91" /></>; break
    case 'tree': body = <><path d="M98 107 V64 M73 98 H123" /><circle cx="98" cy="47" r="28" className="fill-emerald-100 dark:fill-emerald-950/40" /><path d="M98 21 V73 M74 47 H122 M83 35 L98 47 113 35 M83 59 L98 47 113 59" opacity=".6" /></>; break
    case 'mountain': body = <><path d="M27 100 L67 47 88 73 113 34 169 100 Z M113 34 L105 52 H121" /><path d="M67 47 L80 63" /></>; break
    case 'stone': body = <><path d="M58 94 L47 65 67 39 111 30 143 48 150 79 128 101 80 105 Z M72 52 L92 68 M92 68 L72 91" /></>; break
    case 'sun': body = <><circle cx="98" cy="62" r="25" className="fill-amber-100 dark:fill-amber-900/40" /><path d="M98 20 V31 M98 93 V104 M56 62 H45 M151 62 H140 M69 33 L61 25 M135 33 L143 25 M69 91 L61 99 M135 91 L143 99" /></>; break
    case 'night': body = <><path d="M118 29 C80 34 55 65 71 91 C84 111 117 116 138 98 C99 97 82 60 118 29 Z" className="fill-amber-100 dark:fill-amber-900/40" /><path d="M137 35 V43 M133 39 H141 M156 56 V62 M153 59 H159" /></>; break
    case 'bread': body = <><path d="M51 79 Q51 53 98 53 Q145 53 145 79 V94 H51 Z M64 82 L74 62 M88 84 L98 61 M112 84 L122 61 M132 81 L137 69" /></>; break
    case 'sword': body = <><path d="M49 98 L143 27 M129 26 L147 24 143 42 M57 88 L84 102 M43 106 L62 91" /><circle cx="49" cy="98" r="4" className="fill-amber-200" /></>; break
    case 'altar': body = <><path d="M58 100 V61 H138 V100 M48 61 H148 M66 61 V48 H84 V61 M112 61 V48 H130 V61" /><path d="M98 44 C84 35 87 25 98 14 C109 25 112 35 98 44 Z" className="fill-amber-200" /></>; break
    case 'treasure': body = <><circle cx="73" cy="61" r="19" className="fill-amber-200" /><circle cx="126" cy="66" r="17" className="fill-amber-200" /><path d="M73 51 V71 M66 55 H80 M126 57 V75 M119 61 H133" /><rect x="56" y="88" width="90" height="14" rx="3" /></>; break
    case 'earth': body = <><circle cx="98" cy="61" r="39" /><path d="M76 30 Q86 45 105 42 Q118 40 130 52 M65 69 Q83 64 95 77 Q102 90 95 99 M114 83 Q125 74 137 81" /></>; break
    case 'praise': body = <><Person x={98} /><path d="M86 51 L72 31 M110 51 L124 31" /><path d="M98 17 V7 M73 20 L66 11 M123 20 L130 11" /></>; break
    default:
      if (scene?.startsWith('number:')) body = <text x="98" y="88" textAnchor="middle" stroke="none" className="fill-teal-900 text-6xl font-semibold dark:fill-teal-200">{scene.slice(7)}</text>
      else return null
  }
  return <svg viewBox="0 0 196 121" aria-hidden="true" className="mx-auto block h-28 w-full max-w-64 fill-none stroke-teal-900 dark:stroke-teal-200" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M20 105 H176" opacity=".22" />{body}
  </svg>
}

function WordPicture({ word, gloss, image, allowLookup, onImageError }) {
  const [result, setResult] = useState(null)
  const [failed, setFailed] = useState(null)
  const reviewed = isReviewedCatalogImage(word, gloss)
  useEffect(() => {
    if (image || !allowLookup || !word || !reviewed) return
    let current = true
    findHebrewCardImage(word).then(picture => {
      if (current) setResult({ word, picture })
    })
    return () => { current = false }
  }, [word, gloss, image, allowLookup, reviewed])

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
    if (!word || !isReviewedCatalogImage(word, gloss)) return
    let current = true
    findHebrewCardImage(word).then(picture => {
      if (current && picture) setSrc(picture.image_url)
    })
    return () => { current = false }
  }, [word, gloss])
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
          <span className="inline-flex items-center justify-center gap-0.5"><bdi className="font-hebrew-biblical text-lg" lang="he" dir="rtl">{form}</bdi><SpeakButton word={form} /></span>
          <span className="block text-xs">{meaning}</span>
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
        <div>
          <bdi className="inline-block align-middle font-hebrew-biblical text-lg" lang="he" dir="rtl">{from}</bdi>
          <SpeakButton word={from} />
          <span className="block text-xs">{fromGloss}</span>
        </div>
        <span aria-hidden="true">↔</span>
        <div>
          <bdi className="inline-block align-middle font-hebrew-biblical text-lg" lang="he" dir="rtl">{to}</bdi>
          <SpeakButton word={to} />
          <span className="block text-xs">{toGloss}</span>
        </div>
      </div><figcaption className={captionStyle}>{note}</figcaption>
    </figure>
  }
  return <WordPicture word={word} gloss={gloss} image={image} allowLookup={allowLookup} onImageError={onImageError} />
}
