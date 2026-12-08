// Reveal the return target without taking keyboard focus from the Up button.
export function revealGridItem(node) {
  node?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
