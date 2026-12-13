import type { LoaderFunctionArgs } from 'react-router';
import { redirect, Form, useLoaderData } from 'react-router';

import { login } from '../../shopify.server';
import { isDemoMode } from '../../services/demo.server';

import styles from './styles.module.css';

export const loader = ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);

  if (url.searchParams.get('shop') || isDemoMode()) {
    throw redirect(`/app?${url.searchParams.toString()}`);
  }

  return { showForm: Boolean(login) };
};

export default function App() {
  const { showForm } = useLoaderData<typeof loader>();

  return (
    <div className={styles.index}>
      <div className={styles.content}>
        <h1 className={styles.heading}>Staff Store Manager</h1>
        <p className={styles.text}>
          Run a private employee or trade store on Shopify: who can buy what, how much they can spend, and a record of
          every change.
        </p>
        {showForm && (
          <Form className={styles.form} method="post" action="/auth/login">
            <label className={styles.label}>
              <span>Shop domain</span>
              <input className={styles.input} type="text" name="shop" />
              <span>e.g: my-shop-domain.myshopify.com</span>
            </label>
            <button className={styles.button} type="submit">
              Log in
            </button>
          </Form>
        )}
        <ul className={styles.list}>
          <li>
            <strong>Access by customer tag</strong>. Collections only customers tagged staff or b2b-gold can buy,
            enforced at checkout.
          </li>
          <li>
            <strong>Allowances</strong>. A spending allowance per group and period, optionally issued as store credit.
          </li>
          <li>
            <strong>Order limits</strong>. Maximum quantity per product and maximum order value per group.
          </li>
        </ul>
      </div>
    </div>
  );
}
