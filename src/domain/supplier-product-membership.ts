export interface SupplierRecord {
  supplierId: string;
  name: string;
  status: 'ACTIVE' | 'SUSPENDED';
}
export interface ProductRecord {
  sku: string;
  name: string;
  defaultUnit: string;
  status: 'ACTIVE' | 'DISCONTINUED';
}
export interface SupplierProductMembership {
  membershipId: string;
  supplierId: string;
  sku: string;
  status: 'ACTIVE' | 'SUSPENDED';
}
export type MembershipValidationResult =
  | {
      valid: true;
      membership: SupplierProductMembership;
    }
  | {
      valid: false;
      httpStatus: 404 | 422;
      code:
        | 'UNKNOWN_SUPPLIER'
        | 'UNKNOWN_PRODUCT'
        | 'UNLINKED_SUPPLIER_PRODUCT'
        | 'SUSPENDED_SUPPLIER_PRODUCT';
      message: string;
    };
export class SupplierProductRegistry {
  private suppliers = new Map<string, SupplierRecord>();
  private products = new Map<string, ProductRecord>();
  private memberships = new Map<string, Map<string, SupplierProductMembership>>();
  constructor(
    suppliers: SupplierRecord[],
    products: ProductRecord[],
    memberships: SupplierProductMembership[]
  ) {
    for (const s of suppliers) {
      this.suppliers.set(s.supplierId, s);
    }
    for (const p of products) {
      this.products.set(p.sku, p);
    }
    for (const m of memberships) {
      let supplierProducts = this.memberships.get(m.supplierId);
      if (!supplierProducts) {
        supplierProducts = new Map<string, SupplierProductMembership>();
        this.memberships.set(m.supplierId, supplierProducts);
      }
      if (supplierProducts.has(m.sku)) {
        throw new Error(
          `Duplicate supplier-product membership for (${m.supplierId}, ${m.sku})`
        );
      }
      supplierProducts.set(m.sku, m);
    }
  }
  validateReceiptMembership(
    supplierId: string,
    sku: string
  ): MembershipValidationResult {
    const supplier = this.suppliers.get(supplierId);
    if (!supplier) {
      return {
        valid: false,
        httpStatus: 404,
        code: 'UNKNOWN_SUPPLIER',
        message: `Supplier '${supplierId}' is not registered.`,
      };
    }
    const product = this.products.get(sku);
    if (!product) {
      return {
        valid: false,
        httpStatus: 404,
        code: 'UNKNOWN_PRODUCT',
        message: `Product SKU '${sku}' is not registered.`,
      };
    }
    const membership = this.memberships.get(supplierId)?.get(sku);
    if (!membership) {
      return {
        valid: false,
        httpStatus: 422,
        code: 'UNLINKED_SUPPLIER_PRODUCT',
        message: `Supplier '${supplierId}' is not linked to supply product '${sku}'.`,
      };
    }
    if (membership.status !== 'ACTIVE') {
      return {
        valid: false,
        httpStatus: 422,
        code: 'SUSPENDED_SUPPLIER_PRODUCT',
        message: `Membership between supplier '${supplierId}' and product '${sku}' is suspended.`,
      };
    }
    return { valid: true, membership };
  }
}
export const SUPPLIER_PRODUCT_FIXTURES = {
  suppliers: [
    {
      supplierId: 'sup_gvp_001',
      name: 'Green Valley Produce',
      status: 'ACTIVE',
    },
    {
      supplierId: 'sup_sun_002',
      name: 'Sunrise Farms Cooperative',
      status: 'ACTIVE',
    },
    {
      supplierId: 'sup_riv_003',
      name: 'Riverbend Orchards',
      status: 'ACTIVE',
    },
  ] satisfies SupplierRecord[],
  products: [
    {
      sku: 'sku_tomato_roma_crate',
      name: 'Roma Tomatoes - Standard Crate',
      defaultUnit: 'crates',
      status: 'ACTIVE',
    },
    {
      sku: 'sku_apple_gala_crate',
      name: 'Gala Apples - Standard Crate',
      defaultUnit: 'crates',
      status: 'ACTIVE',
    },
  ] satisfies ProductRecord[],
  memberships: [
    {
      membershipId: 'spm_gvp_tomato_01',
      supplierId: 'sup_gvp_001',
      sku: 'sku_tomato_roma_crate',
      status: 'ACTIVE',
    },
    {
      membershipId: 'spm_sun_tomato_02',
      supplierId: 'sup_sun_002',
      sku: 'sku_tomato_roma_crate',
      status: 'ACTIVE',
    },
    {
      membershipId: 'spm_riv_apple_03',
      supplierId: 'sup_riv_003',
      sku: 'sku_apple_gala_crate',
      status: 'ACTIVE',
    },
  ] satisfies SupplierProductMembership[],
  receiptPayloads: {
    validPrimarySupplier: {
      sourceMessageId: 'msg_ndc_20261209_088',
      supplierId: 'sup_gvp_001',
      externalReceiptRef: 'ext_rcpt_20261209_088',
      warehouseId: 'wh_ndc_014',
      snapshotId: 'snap_20261209_0042',
      sku: 'sku_tomato_roma_crate',
      unit: 'crates',
      receivedQuantity: 210,
      receivedAt: '2026-12-09T11:15:00Z',
    },
    validSecondSupplierSameProduct: {
      sourceMessageId: 'msg_ndc_20261209_089',
      supplierId: 'sup_sun_002',
      externalReceiptRef: 'ext_rcpt_20261209_089',
      warehouseId: 'wh_ndc_014',
      snapshotId: 'snap_20261209_0043',
      sku: 'sku_tomato_roma_crate',
      unit: 'crates',
      receivedQuantity: 150,
      receivedAt: '2026-12-09T11:30:00Z',
    },
    unknownSupplier: {
      sourceMessageId: 'msg_ndc_20261209_090',
      supplierId: 'sup_unknown_999',
      externalReceiptRef: 'ext_rcpt_20261209_090',
      warehouseId: 'wh_ndc_014',
      snapshotId: 'snap_20261209_0044',
      sku: 'sku_tomato_roma_crate',
      unit: 'crates',
      receivedQuantity: 100,
      receivedAt: '2026-12-09T11:45:00Z',
    },
    unknownProduct: {
      sourceMessageId: 'msg_ndc_20261209_091',
      supplierId: 'sup_gvp_001',
      externalReceiptRef: 'ext_rcpt_20261209_091',
      warehouseId: 'wh_ndc_014',
      snapshotId: 'snap_20261209_0045',
      sku: 'sku_unknown_mango',
      unit: 'crates',
      receivedQuantity: 100,
      receivedAt: '2026-12-09T12:00:00Z',
    },
    unlinkedRegisteredSupplierProduct: {
      sourceMessageId: 'msg_ndc_20261209_092',
      supplierId: 'sup_riv_003',
      externalReceiptRef: 'ext_rcpt_20261209_092',
      warehouseId: 'wh_ndc_014',
      snapshotId: 'snap_20261209_0046',
      sku: 'sku_tomato_roma_crate',
      unit: 'crates',
      receivedQuantity: 90,
      receivedAt: '2026-12-09T12:15:00Z',
    },
  },
};
