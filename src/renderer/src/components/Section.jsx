import { memo } from 'react'

// Grouped settings card with a title and short description above its content.
// Memoized since its props (title/icon/description) are static per call site
// — this just skips re-rendering the card chrome when an unrelated sibling
// in App re-renders (e.g. the status strip updating during a capture).
// eslint-disable-next-line react/prop-types -- no prop-types dependency in this small app
export const Section = memo(function Section({ title, icon, description, children }) {
  return (
    <section className="card">
      <div>
        <h2 className="card__title">
          {icon && <span>{icon}</span>}
          {title}
        </h2>
        {description && <p className="card__desc">{description}</p>}
      </div>
      <div className="card__body">{children}</div>
    </section>
  )
})
