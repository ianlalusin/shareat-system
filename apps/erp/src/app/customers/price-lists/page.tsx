import Link from 'next/link';
import { requireSession } from '../../../lib/session';
import { createPriceListAction, setDefaultPriceListAction } from '../actions';
import { listLists } from '../lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { withFlash } from '@/lib/flash';
import { Badge, ConfirmDestructive, DialogActions, Field, FlashBanner, FormGrid, FormModal, Input, LinkRow, RowAction, RowLink, Table, Td, Th } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { PRICE_LIST_ADD_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { NAV_LINK } from '@/components/action-link';

export const metadata = { title: 'Price lists — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  error?: string;
  ok?: string;
}

export default async function PriceListsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams);
  const { actor } = await requireSession('/customers/price-lists');
  const lists = await listLists(actor.orgId);

  return (
    <Page density="table">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 basis-[16rem]">
          <Link data-screen-return href="/customers" className={NAV_LINK}>
            Customers
          </Link>
          <h1 className="mt-2 text-2xl font-semibold">Price lists</h1>
          <PageDescription>
            What the business charges, per item. A customer is given one list, and an order line takes
            its rate; a customer with no list uses the <strong>default list</strong>. Each item has{' '}
            <strong>one price per list</strong>: a fixed rate, or the delivery cost plus an amount or a
            percent. No volume discounts or dated promotions.
          </PageDescription>
        </div>
        {/* T-448: the add form opens from the header instead of sitting under the list. */}
        <FormModal trigger="+ Price list" triggerLabel="New price list" title="New price list" size="sm">
          <CheckedForm rules={PRICE_LIST_ADD_RULES} action={createPriceListAction} className="space-y-4">
            <FormGrid layout="fields">
              <Field width="name" label="Name" rule={PRICE_LIST_ADD_RULES.name}>
                <Input {...nativeAttrs(PRICE_LIST_ADD_RULES.name)} placeholder="Wholesale — meat" className="w-full" />
              </Field>
              <Field width="long" label="Description" hint="Optional.">
                <Input name="description" className="w-full" />
              </Field>
            </FormGrid>
            <DialogActions>
              <SubmitButton variant="primary">
                Save
              </SubmitButton>
            </DialogActions>
          </CheckedForm>
        </FormModal>
      </div>

      <FlashBanner flash={sp} />

      {lists.length > 0 ? (
        <Table label="Price lists">
          <thead>
            <tr>
              <Th>Price list</Th>
              <Th>Description</Th>
              <Th>Default</Th>
              <Th>Actions</Th>
            </tr>
          </thead>
          <tbody>
            {lists.map((l) => (
              <LinkRow key={l.id}>
                <Td className="font-medium">
                  <RowLink href={`/customers/price-lists/${l.id}`}>{l.name}</RowLink>
                </Td>
                <Td className="text-xs text-muted">{l.description ?? ''}</Td>
                <Td>{l.isDefault && <Badge tone="success" label="Default" />}</Td>
                <Td>
                  <RowAction>
                    {/* T-649: one list is the default. A confirm first: it changes what every customer with no list of their own is charged. */}
                    <form action={setDefaultPriceListAction}>
                      {l.isDefault ? (
                        <ConfirmDestructive
                          tier="confirm"
                          quiet
                          label="Stop being default"
                          shortLabel="Unset default"
                          consequence={`${l.name} stops being the default. A customer with no list of their own then has rates typed on each order.`}
                        />
                      ) : (
                        <>
                          <input type="hidden" name="priceListId" value={l.id} />
                          <ConfirmDestructive
                            tier="confirm"
                            quiet
                            label="Make default"
                            consequence={`Make ${l.name} the default list? A customer with no list of their own is then priced from it.${lists.some((x) => x.isDefault) ? ' The current default stops being the default.' : ''}`}
                          />
                        </>
                      )}
                    </form>
                  </RowAction>
                </Td>
              </LinkRow>
            ))}
          </tbody>
        </Table>
      ) : (
        <p className="text-sm text-neutral-500 dark:text-neutral-400">No price lists yet.</p>
      )}
    </Page>
  );
}
