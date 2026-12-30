import { SectionTabs } from '@/components/SectionTabs';
import { Badge } from '@/components/ui/misc';
import { useWorkspace } from '@/hooks/useWorkspace';

// D-221: food businesses get a Kitchen screen tab.
const FOOD = ['restaurant', 'bakery', 'events', 'hotel'];
export const isFoodBusiness = (ws) => FOOD.includes(ws?.industry);

export function CommerceTabs() {
  const { workspace } = useWorkspace();
  return (
    <SectionTabs
      label="Orders & Products"
      tabs={[
        ['orders', 'Orders', true],
        ...(isFoodBusiness(workspace) ? [['orders/kitchen', 'Kitchen']] : []),
        ['orders/products', 'Products'],
        ['orders/coupons', 'Discounts'],
        ['orders/documents', 'Quotes & invoices'],
        ['orders/transfers', 'Bank transfers'],
        ['orders/settings', 'Delivery & shop'],
      ]}
    />
  );
}

export const ORDER_STATUS = {
  pending_payment: ['warning', 'Waiting for payment'],
  paid: ['success', 'Paid'],
  processing: ['default', 'Being prepared'],
  ready: ['default', 'Ready for pickup'],
  out_for_delivery: ['default', 'Out for delivery'],
  completed: ['secondary', 'Completed'],
  cancelled: ['danger', 'Cancelled'],
  refunded: ['danger', 'Refunded'],
};

export function OrderStatus({ status }) {
  const [v, l] = ORDER_STATUS[status] ?? ['secondary', status];
  return <Badge variant={v}>{l}</Badge>;
}

export const PAYMENT = {
  unpaid: 'Unpaid',
  paid: 'Paid',
  refunded: 'Refunded',
  failed: 'Failed',
  pay_on_delivery: 'Pay on delivery',
};

/** "2,500" ↔ minor units for money inputs. */
export const toMajorInput = (minor) => (minor == null ? '' : String(Number(minor) / 100));
export const toMinor = (v) => {
  const n = Number(String(v).replace(/[^\d.]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
};

export const DOC_STATUS = {
  draft: ['secondary', 'Draft'],
  sent: ['default', 'Sent'],
  viewed: ['default', 'Viewed'],
  accepted: ['success', 'Accepted'],
  declined: ['danger', 'Declined'],
  paid: ['success', 'Paid'],
  void: ['secondary', 'Void'],
  expired: ['secondary', 'Expired'],
  overdue: ['danger', 'Overdue'],
};

export function DocStatus({ status }) {
  const [v, l] = DOC_STATUS[status] ?? ['secondary', status];
  return <Badge variant={v}>{l}</Badge>;
}
