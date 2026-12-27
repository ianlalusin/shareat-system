/** T-389: the settings form keeps what was typed after a refused save. The record is the store id. */
import { defineTypedForm } from '@/lib/keep-typing';

export const ONLINE_ORDERING_EDIT = defineTypedForm({
  form: 'online.ordering',
  fields: ['openMode', 'opensAt', 'closesAt', 'prepMinutes', 'pickupOn', 'deliveryOn', 'deliveryFee', 'deliveryRadiusKm', 'minOrder', 'lat', 'lng', 'walletName', 'walletNumber', 'walletQrFileId', 'walletQrRemoved', 'contactPhone', 'serviceNote'],
});
