import { useState } from 'react';
import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { Form, useActionData, useLoaderData } from 'react-router';

import { login } from '../../shopify.server';
import { isPublicDemo } from '../../services/demo.server';
import { loginErrorMessage } from './error.server';

/** The public demo has no Shopify login, so it never starts one for a shop someone types in. */
function refuseInPublicDemo() {
  if (isPublicDemo()) throw new Response('Not found', { status: 404 });
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  refuseInPublicDemo();
  const errors = loginErrorMessage(await login(request));

  return { errors };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  refuseInPublicDemo();
  const errors = loginErrorMessage(await login(request));

  return {
    errors,
  };
};

export default function Auth() {
  const loaderData = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const [shop, setShop] = useState('');
  const { errors } = actionData || loaderData;

  return (
    <>
      <script src="https://cdn.shopify.com/shopifycloud/polaris-2.js" />
      <s-page>
        <Form method="post">
          <s-section heading="Log in">
            <s-text-field
              name="shop"
              label="Shop domain"
              details="example.myshopify.com"
              value={shop}
              onChange={(e) => {
                setShop(e.currentTarget.value);
              }}
              autocomplete="on"
              error={errors.shop}
            ></s-text-field>
            <s-button type="submit">Log in</s-button>
          </s-section>
        </Form>
      </s-page>
    </>
  );
}
