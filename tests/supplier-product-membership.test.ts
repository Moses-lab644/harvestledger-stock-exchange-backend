import { describe, it, expect } from 'vitest';
import {
  SupplierProductRegistry,
  SUPPLIER_PRODUCT_FIXTURES,
} from '../src/domain/supplier-product-membership.js';
describe('Supplier-Product Membership Contract & Validation', () => {
  const registry = new SupplierProductRegistry(
    SUPPLIER_PRODUCT_FIXTURES.suppliers,
    SUPPLIER_PRODUCT_FIXTURES.products,
    SUPPLIER_PRODUCT_FIXTURES.memberships
  );
  it('accepts valid receipts from two different suppliers selling the same product', () => {
    const first = SUPPLIER_PRODUCT_FIXTURES.receiptPayloads.validPrimarySupplier;
    const second =
      SUPPLIER_PRODUCT_FIXTURES.receiptPayloads.validSecondSupplierSameProduct;
    expect(
      registry.validateReceiptMembership(first.supplierId, first.sku)
    ).toEqual({
      valid: true,
      membership: {
        membershipId: 'spm_gvp_tomato_01',
        supplierId: 'sup_gvp_001',
        sku: 'sku_tomato_roma_crate',
        status: 'ACTIVE',
      },
    });
    expect(
      registry.validateReceiptMembership(second.supplierId, second.sku)
    ).toEqual({
      valid: true,
      membership: {
        membershipId: 'spm_sun_tomato_02',
        supplierId: 'sup_sun_002',
        sku: 'sku_tomato_roma_crate',
        status: 'ACTIVE',
      },
    });
  });
  it('distinguishes unknown supplier IDs (404 UNKNOWN_SUPPLIER) from unlinked pairings', () => {
    const unknownSupplier =
      SUPPLIER_PRODUCT_FIXTURES.receiptPayloads.unknownSupplier;
    expect(
      registry.validateReceiptMembership(
        unknownSupplier.supplierId,
        unknownSupplier.sku
      )
    ).toEqual({
      valid: false,
      httpStatus: 404,
      code: 'UNKNOWN_SUPPLIER',
      message: "Supplier 'sup_unknown_999' is not registered.",
    });
  });
  it('distinguishes unknown product SKUs (404 UNKNOWN_PRODUCT) from unlinked pairings', () => {
    const unknownProduct =
      SUPPLIER_PRODUCT_FIXTURES.receiptPayloads.unknownProduct;
    expect(
      registry.validateReceiptMembership(
        unknownProduct.supplierId,
        unknownProduct.sku
      )
    ).toEqual({
      valid: false,
      httpStatus: 404,
      code: 'UNKNOWN_PRODUCT',
      message: "Product SKU 'sku_unknown_mango' is not registered.",
    });
  });
  it('rejects a registered supplier supplying an unlinked registered product (422 UNLINKED_SUPPLIER_PRODUCT)', () => {
    const unlinked =
      SUPPLIER_PRODUCT_FIXTURES.receiptPayloads
        .unlinkedRegisteredSupplierProduct;
    expect(
      registry.validateReceiptMembership(unlinked.supplierId, unlinked.sku)
    ).toEqual({
      valid: false,
      httpStatus: 422,
      code: 'UNLINKED_SUPPLIER_PRODUCT',
      message:
        "Supplier 'sup_riv_003' is not linked to supply product 'sku_tomato_roma_crate'.",
    });
  });
  it('keeps distinct supplier-SKU pairs unambiguous even when identifiers contain :: separators', () => {
    const collisionRegistry = new SupplierProductRegistry(
      [
        { supplierId: 'a', name: 'Supplier A', status: 'ACTIVE' },
        { supplierId: 'a::b', name: 'Supplier A::B', status: 'ACTIVE' },
      ],
      [
        {
          sku: 'b::c',
          name: 'Product B::C',
          defaultUnit: 'crates',
          status: 'ACTIVE',
        },
        {
          sku: 'c',
          name: 'Product C',
          defaultUnit: 'crates',
          status: 'ACTIVE',
        },
      ],
      [
        {
          membershipId: 'spm_sep_01',
          supplierId: 'a',
          sku: 'b::c',
          status: 'ACTIVE',
        },
      ]
    );
    expect(collisionRegistry.validateReceiptMembership('a', 'b::c')).toEqual({
      valid: true,
      membership: {
        membershipId: 'spm_sep_01',
        supplierId: 'a',
        sku: 'b::c',
        status: 'ACTIVE',
      },
    });
    expect(collisionRegistry.validateReceiptMembership('a::b', 'c')).toEqual({
      valid: false,
      httpStatus: 422,
      code: 'UNLINKED_SUPPLIER_PRODUCT',
      message: "Supplier 'a::b' is not linked to supply product 'c'.",
    });
  });
  it('enforces composite uniqueness on (supplier_id, sku)', () => {
    expect(
      () =>
        new SupplierProductRegistry(
          SUPPLIER_PRODUCT_FIXTURES.suppliers,
          SUPPLIER_PRODUCT_FIXTURES.products,
          [
            ...SUPPLIER_PRODUCT_FIXTURES.memberships,
            {
              membershipId: 'spm_duplicate_01',
              supplierId: 'sup_gvp_001',
              sku: 'sku_tomato_roma_crate',
              status: 'ACTIVE',
            },
          ]
        )
    ).toThrow(
      'Duplicate supplier-product membership for (sup_gvp_001, sku_tomato_roma_crate)'
    );
  });
});
