// The access-rule form, read as a sentence: "Only [groups] can [buy from / buy up to N from] [collection]".
// Used on the Rules page for a new rule and on a rule's own page to change it.

import { useState } from 'react';
import { Form, Link } from 'react-router';
import type { FieldErrors } from '../lib/forms';
import { Chip, Icon, RadioCard } from './ui';

export interface RuleBuilderGroup {
  tag: string;
  name: string;
}

export interface RuleBuilderCollection {
  id: string;
  title: string;
  productsCount: number;
}

export interface RuleBuilderValues {
  allowedTags: string[];
  anyGroup: boolean;
  collectionIds: string[];
  maxPerOrder: string;
  mode: 'BLOCK' | 'HIDE';
  message: string;
  enabled: boolean;
}

export const EMPTY_RULE: RuleBuilderValues = {
  allowedTags: [],
  anyGroup: false,
  collectionIds: [],
  maxPerOrder: '',
  mode: 'BLOCK',
  message: '',
  enabled: true,
};

export function RuleBuilder({
  action,
  groups,
  collections,
  initial,
  errors,
  busy,
  heading,
  submitLabel,
}: {
  action?: string;
  groups: readonly RuleBuilderGroup[];
  collections: readonly RuleBuilderCollection[];
  initial: RuleBuilderValues;
  errors: FieldErrors;
  busy: boolean;
  heading: string;
  submitLabel: string;
}) {
  const [values, setValues] = useState(initial);
  const limited = values.maxPerOrder !== '';
  const pickedGroups = groups.filter((group) => values.allowedTags.includes(group.tag));
  const pickedCollections = collections.filter((collection) => values.collectionIds.includes(collection.id));

  const toggleTag = (tag: string) => {
    setValues((current) => ({
      ...current,
      anyGroup: false,
      allowedTags: current.allowedTags.includes(tag)
        ? current.allowedTags.filter((item) => item !== tag)
        : [...current.allowedTags, tag],
    }));
  };
  const toggleCollection = (id: string) => {
    setValues((current) => ({
      ...current,
      collectionIds: current.collectionIds.includes(id)
        ? current.collectionIds.filter((item) => item !== id)
        : [...current.collectionIds, id],
    }));
  };

  return (
    <Form method="post" action={action} className="card pad stack g16" aria-label={heading}>
      <input type="hidden" name="intent" value="save" />
      {values.anyGroup ? <input type="hidden" name="anyGroup" value="on" /> : null}
      {values.allowedTags.map((tag) => (
        <input key={tag} type="hidden" name="allowedTags" value={tag} />
      ))}
      {values.collectionIds.map((id) => (
        <input key={id} type="hidden" name="collectionIds" value={id} />
      ))}
      <input type="hidden" name="verb" value={limited ? 'some' : 'all'} />
      <input type="hidden" name="enabled" value={values.enabled ? 'on' : 'off'} />

      <div className="spread">
        <h2 className="h2">{heading}</h2>
        <span className="sm mut">Read it as a sentence, fill the blanks</span>
      </div>

      <div className="inline g8 sentence">
        <span>{values.anyGroup ? 'Anyone in a' : 'Only'}</span>
        <details className="menu picker">
          <summary
            className={errors.allowedTags ? 'picker__box has-error' : 'picker__box'}
            aria-invalid={errors.allowedTags ? true : undefined}
            aria-describedby={errors.allowedTags ? 'rule-error-allowedTags' : undefined}
          >
            {/* Named by its visible chips, so a screen reader hears what is picked, not just "Groups". */}
            <span className="sr-only">Groups: </span>
            {values.anyGroup ? (
              <Chip tone="teal">group</Chip>
            ) : pickedGroups.length ? (
              pickedGroups.map((group) => (
                <Chip key={group.tag} tone="teal">
                  {group.name}
                </Chip>
              ))
            ) : (
              <span className="mut">Pick groups</span>
            )}
            <Icon name="down" size={14} className="c-muted" />
          </summary>
          <div className="menu__list" role="group" aria-label="Groups that can buy">
            {groups.map((group) => (
              <label key={group.tag} className="picker__option">
                <input
                  type="checkbox"
                  className="check"
                  checked={!values.anyGroup && values.allowedTags.includes(group.tag)}
                  onChange={() => {
                    toggleTag(group.tag);
                  }}
                />
                {group.name} <span className="mut sm">tag: {group.tag}</span>
              </label>
            ))}
            <label className="picker__option divided">
              <input
                type="checkbox"
                className="check"
                checked={values.anyGroup}
                onChange={(event) => {
                  const on = event.currentTarget.checked;
                  setValues((current) => ({ ...current, anyGroup: on, allowedTags: on ? [] : current.allowedTags }));
                }}
              />
              Anyone in a group
            </label>
          </div>
        </details>
        <span>can</span>
        <select
          className="input sentence__select"
          aria-label="How much they can buy"
          value={limited ? 'some' : 'all'}
          onChange={(event) => {
            const some = event.currentTarget.value === 'some';
            setValues((current) => ({ ...current, maxPerOrder: some ? current.maxPerOrder || '2' : '' }));
          }}
        >
          <option value="all">buy from</option>
          <option value="some">buy up to</option>
        </select>
        {limited ? (
          <>
            <input
              className={errors.maxPerOrder ? 'input has-error' : 'input'}
              name="maxPerOrder"
              inputMode="numeric"
              aria-label="Most per order"
              style={{ width: 64 }}
              value={values.maxPerOrder}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setValues((current) => ({ ...current, maxPerOrder: value }));
              }}
            />
            <span>per order from</span>
          </>
        ) : null}
        <details className="menu picker">
          <summary
            className={
              errors.collectionIds
                ? 'picker__box has-error'
                : pickedCollections.length
                  ? 'picker__box'
                  : 'picker__box ask'
            }
            aria-invalid={errors.collectionIds ? true : undefined}
            aria-describedby={errors.collectionIds ? 'rule-error-collectionIds' : undefined}
          >
            <span className="sr-only">Collections: </span>
            {pickedCollections.length ? (
              pickedCollections.map((collection) => (
                <Chip key={collection.id} tone="info">
                  <Icon name="lock" size={12} />
                  {collection.title}
                </Chip>
              ))
            ) : (
              <span className="mut">Pick a collection</span>
            )}
            <Icon name="down" size={14} className="c-muted" />
          </summary>
          <div className="menu__list" role="group" aria-label="Collections to lock">
            {collections.length === 0 ? (
              <span className="mut sm picker__option">The store has no collections yet.</span>
            ) : null}
            {collections.map((collection) => (
              <label key={collection.id} className="picker__option">
                <input
                  type="checkbox"
                  className="check"
                  checked={values.collectionIds.includes(collection.id)}
                  onChange={() => {
                    toggleCollection(collection.id);
                  }}
                />
                {collection.title} <span className="mut sm num">{collection.productsCount} products</span>
              </label>
            ))}
          </div>
        </details>
      </div>
      {(['allowedTags', 'collectionIds', 'maxPerOrder'] as const).map((field) =>
        errors[field] ? (
          <p key={field} id={`rule-error-${field}`} className="field-error">
            {errors[field]}
          </p>
        ) : null,
      )}

      <div className="radio-cards">
        <RadioCard
          name="mode"
          value="BLOCK"
          title="Block at checkout"
          checked={values.mode === 'BLOCK'}
          onChange={() => {
            setValues((current) => ({ ...current, mode: 'BLOCK' }));
          }}
        >
          The cart can&apos;t be paid. The shopper sees which item to remove.
        </RadioCard>
        <RadioCard
          name="mode"
          value="HIDE"
          title="Hide Add to cart"
          checked={values.mode === 'HIDE'}
          onChange={() => {
            setValues((current) => ({ ...current, mode: 'HIDE' }));
          }}
        >
          Needs the theme block. Checkout still blocks as a backstop.
        </RadioCard>
      </div>

      <label className="field">
        <span>
          Message at checkout <span className="mut">(optional)</span>
        </span>
        <input
          className={errors.message ? 'input has-error' : 'input'}
          name="message"
          placeholder="{product} is not available on your account."
          value={values.message}
          onChange={(event) => {
            const value = event.currentTarget.value;
            setValues((current) => ({ ...current, message: value }));
          }}
        />
        {errors.message ? (
          <span className="field-error">{errors.message}</span>
        ) : (
          <span className="hint">
            Leave it empty to use the message in Settings. {'{product}'} becomes the product&apos;s name.
          </span>
        )}
      </label>

      <div className="inline g8" style={{ justifyContent: 'flex-end' }}>
        <Link
          className="btn"
          to="/app/rules"
          onClick={() => {
            setValues(initial);
          }}
        >
          Cancel
        </Link>
        <button type="submit" className="btn p" disabled={busy}>
          {submitLabel}
        </button>
      </div>
    </Form>
  );
}
