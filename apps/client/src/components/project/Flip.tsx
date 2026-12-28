import { Component, type RefObject } from 'react'

type Props = {
  container: RefObject<HTMLElement | null>
  /** What is where. Things move only when this changes, and only those with `data-card`. */
  order: unknown
  /** One that the person put in its place, which therefore is there already. */
  except?: string | null
}
type Places = Map<string, DOMRect>

/** Lets cards slide to their new places. A class, because hooks cannot look at the page before it changes. */
export class Flip extends Component<Props> {
  private places(): Places {
    const cards = this.props.container.current?.querySelectorAll<HTMLElement>('[data-card]') ?? []
    return new Map([...cards].map((card) => [card.dataset.card!, card.getBoundingClientRect()]))
  }
  getSnapshotBeforeUpdate(before: Props): Places | null {
    if (before.order === this.props.order) return null
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return null
    return this.places()
  }
  componentDidUpdate(_props: Props, _state: unknown, before: Places | null) {
    if (!before) return
    for (const card of this.props.container.current?.querySelectorAll<HTMLElement>('[data-card]') ?? []) {
      const id = card.dataset.card!
      const [from, to] = [before.get(id), card.getBoundingClientRect()]
      if (!from || id === this.props.except || to.bottom < 0 || to.top > innerHeight) continue
      const [x, y] = [from.left - to.left, from.top - to.top]
      if (x || y) {
        card.animate?.([{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }], {
          duration: 220,
          easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
        })
      }
    }
  }
  render() {
    return null
  }
}
