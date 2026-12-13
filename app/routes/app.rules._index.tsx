import type { LoaderFunctionArgs } from 'react-router';
import { useLoaderData } from 'react-router';
import { requireAdmin } from '../services/context.server';
import { listRules } from '../services/groups.server';

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const rules = await listRules(shop.domain);
  return {
    rules: rules.map((rule) => ({
      id: rule.id,
      name: rule.name,
      collections: (rule.collections as { id: string; title: string }[]).map((collection) => collection.title),
      allowedTags: rule.allowedTags,
      enabled: rule.enabled,
      customMessage: rule.message !== null,
    })),
  };
};

export default function Rules() {
  const { rules } = useLoaderData<typeof loader>();
  return (
    <s-page heading="Access rules">
      <s-button slot="primary-action" variant="primary" href="/app/rules/new">
        Add rule
      </s-button>
      <s-section padding="none">
        {rules.length === 0 ? (
          <s-box padding="large">
            <s-stack gap="base" alignItems="center">
              <s-heading>No access rules yet</s-heading>
              <s-paragraph>
                An access rule keeps collections for some customer tags only, for example uniforms for staff.
              </s-paragraph>
              <s-button variant="primary" href="/app/rules/new">
                Add rule
              </s-button>
            </s-stack>
          </s-box>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Rule</s-table-header>
              <s-table-header>Collections</s-table-header>
              <s-table-header>Who can buy</s-table-header>
              <s-table-header>Status</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {rules.map((rule) => (
                <s-table-row key={rule.id}>
                  <s-table-cell>
                    <s-link href={`/app/rules/${rule.id}`}>{rule.name}</s-link>
                  </s-table-cell>
                  <s-table-cell>{rule.collections.join(', ')}</s-table-cell>
                  <s-table-cell>
                    <s-stack direction="inline" gap="small-200">
                      {rule.allowedTags.map((tag) => (
                        <s-badge key={tag}>{tag}</s-badge>
                      ))}
                    </s-stack>
                  </s-table-cell>
                  <s-table-cell>
                    {rule.enabled ? <s-badge tone="success">On</s-badge> : <s-badge>Off</s-badge>}
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>
      <s-section heading="How access rules work">
        <s-paragraph>
          At checkout, a product from a rule&apos;s collections can only be bought by a signed-in customer who carries
          one of the rule&apos;s tags. Everyone else sees a message naming the product and cannot check out until it is
          out of the cart. Rules only protect checkout: hide the collections from the storefront menu too if they should
          not be seen.
        </s-paragraph>
      </s-section>
    </s-page>
  );
}
