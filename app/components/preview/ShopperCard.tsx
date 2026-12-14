import { useState } from 'react';
import type { PreviewView } from '../../services/preview.server';
import { Avatar, closeMenus, Tile } from '../ui';

const OTHERS = [
  ['retail', 'A signed-in customer without a group'],
  ['guest', 'A shopper who is not signed in'],
] as const;

function describe(view: PreviewView): { name: string; line: string } {
  if (view.shopper) {
    return {
      name: view.shopper.name,
      line: view.shopper.hasAccount
        ? view.shopper.line
        : `${view.shopper.line} · no store account, so checkout sees a guest`,
    };
  }
  return view.who === 'retail'
    ? { name: OTHERS[0][1], line: 'No group tag: only collections open to everyone' }
    : { name: OTHERS[1][1], line: 'Not signed in: staff-only collections ask them to sign in' };
}

/** Who is shopping, with a menu to pick anyone else. */
export function ShopperCard({ view, onChoose }: { view: PreviewView; onChoose: (who: string) => void }) {
  const [filter, setFilter] = useState('');
  const { name, line } = describe(view);
  const byGroup = new Map<string, PreviewView['people']>();
  for (const person of view.people) {
    if (filter && !person.name.toLowerCase().includes(filter.toLowerCase())) continue;
    byGroup.set(person.group, [...(byGroup.get(person.group) ?? []), person]);
  }
  const choose = (who: string) => {
    closeMenus();
    onChoose(who);
  };

  return (
    <section className="card pad16 inline g12">
      {view.shopper ? (
        <Avatar initials={view.shopper.initials} size={36} />
      ) : (
        <Tile icon="customers" background="#f1f1f1" color="#616161" size={36} />
      )}
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="strong ink">{name}</div>
        <div className="sm mut">{line}</div>
      </div>
      <details className="menu">
        <summary className="btn">Change shopper</summary>
        <div className="menu__list wide">
          <input
            className="input"
            placeholder="Find a person"
            aria-label="Find a person"
            value={filter}
            onChange={(event) => {
              setFilter(event.currentTarget.value);
            }}
          />
          {[...byGroup].map(([group, people]) => (
            <div key={group}>
              <div className="menu__heading">{group}</div>
              {people.map((person) => (
                <button
                  key={person.id}
                  type="button"
                  aria-current={person.id === view.who || undefined}
                  onClick={() => {
                    choose(person.id);
                  }}
                >
                  {person.name}
                  {person.hasAccount ? null : <span className="sm mut"> · no store account</span>}
                </button>
              ))}
            </div>
          ))}
          <div className="menu__heading">Others</div>
          {OTHERS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-current={key === view.who || undefined}
              onClick={() => {
                choose(key);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </details>
    </section>
  );
}
