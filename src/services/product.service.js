const prisma = require('../config/db');
const { logAudit } = require('./audit.service');

// Helper to parse supplier info and clean description
const parseProductDescription = (desc) => {
  if (!desc) return { description: null, supplier_id: null, supplier_name: null };
  const supplierIdMatch = desc.match(/SUPPLIER_ID:([a-f0-9-]+)/i);
  const supplierNameMatch = desc.match(/SUPPLIER:([^|]+)/i);
  
  const supplier_id = supplierIdMatch ? supplierIdMatch[1].trim() : null;
  const supplier_name = supplierNameMatch ? supplierNameMatch[1].trim() : null;
  
  // Clean description by removing SUPPLIER_ID and SUPPLIER tags
  let cleaned = desc
    .replace(/SUPPLIER_ID:[a-f0-9-]+/gi, '')
    .replace(/SUPPLIER:[^|]+/gi, '')
    .replace(/\|\s*\|/g, '|')
    .replace(/^\s*\|\s*/, '')
    .replace(/\s*\|\s*$/, '')
    .trim();

  return {
    description: cleaned || null,
    supplier_id,
    supplier_name
  };
};

const buildProductDescription = (rawDesc, supplierId, supplierName) => {
  let parts = [];
  if (rawDesc && rawDesc.trim()) {
    // Strip existing supplier markers if any
    const cleaned = rawDesc
      .replace(/SUPPLIER_ID:[a-f0-9-]+/gi, '')
      .replace(/SUPPLIER:[^|]+/gi, '')
      .replace(/\|\s*\|/g, '|')
      .replace(/^\s*\|\s*/, '')
      .replace(/\s*\|\s*$/, '')
      .trim();
    if (cleaned) parts.push(cleaned);
  }
  if (supplierId) parts.push(`SUPPLIER_ID:${supplierId}`);
  if (supplierName) parts.push(`SUPPLIER:${supplierName}`);
  return parts.length > 0 ? parts.join(' | ') : null;
};

const getProducts = async (business_id, queryParams = {}) => {
  const {
    page = 1,
    limit = 20,
    search = '',
    category,
    categoryId,
    sortBy = 'name',
    sortOrder = 'asc'
  } = queryParams;

  const pageNum = parseInt(page, 10);
  const limitNum = parseInt(limit, 10);
  const skip = (pageNum - 1) * limitNum;
  const activeCategoryId = categoryId || category;

  const where = {
    business_id,
    is_active: true,
    ...(activeCategoryId ? { category_id: activeCategoryId } : {}),
    ...(search ? {
      OR: [
        { name: { contains: search, mode: 'insensitive' } },
        { sku: { contains: search, mode: 'insensitive' } },
        { barcode: { contains: search, mode: 'insensitive' } }
      ]
    } : {})
  };

  const total = await prisma.products.count({ where });
  const productsList = await prisma.products.findMany({
    where,
    skip,
    take: limitNum,
    orderBy: { [sortBy === 'item_name' ? 'name' : sortBy]: sortOrder.toLowerCase() },
    include: {
      categories: true,
      brands: true,
      product_stock: true,
      product_variants: {
        include: {
          colors: true,
          sizes: true
        }
      }
    }
  });

  const { getCurrentStock } = require('./stock.service');
  const stockRes = await getCurrentStock(business_id, { limit: 1000 });
  const stockMap = new Map((stockRes.stock || []).map(s => [s.id, s]));

  const productsWithStock = productsList.map((p) => {
    const liveStockObj = stockMap.get(p.id);
    const calcStock = liveStockObj ? Number(liveStockObj.stockQuantity || 0) : Number(p.opening_stock || 0);
    const parsedDesc = parseProductDescription(p.description);

    const formattedVariants = (p.product_variants || []).map(v => {
      const liveV = (liveStockObj?.variants || []).find(lv => lv.id === v.id);
      const vStock = liveV ? Number(liveV.quantity || 0) : Number(v.current_stock || v.opening_stock || 0);
      return {
        ...v,
        current_stock: vStock,
        quantity: vStock
      };
    });

    return {
      ...p,
      description: parsedDesc.description,
      supplier_id: parsedDesc.supplier_id,
      supplier_name: parsedDesc.supplier_name,
      supplier: parsedDesc.supplier_name ? { id: parsedDesc.supplier_id, name: parsedDesc.supplier_name } : null,
      product_variants: formattedVariants,
      variants: formattedVariants,
      stockQuantity: calcStock,
      quantity: calcStock,
      current_stock: calcStock
    };
  });

  return {
    products: productsWithStock,
    pagination: {
      page: pageNum,
      limit: limitNum,
      total,
      totalPages: Math.ceil(total / limitNum)
    }
  };
};

const getProductById = async (business_id, id) => {
  const product = await prisma.products.findFirst({
    where: { id, business_id },
    include: {
      categories: true,
      brands: true
    }
  });

  if (!product) {
    const err = new Error('Product not found');
    err.statusCode = 404;
    throw err;
  }
  const parsedDesc = parseProductDescription(product.description);
  return {
    ...product,
    description: parsedDesc.description,
    supplier_id: parsedDesc.supplier_id,
    supplier_name: parsedDesc.supplier_name,
    supplier: parsedDesc.supplier_name ? { id: parsedDesc.supplier_id, name: parsedDesc.supplier_name } : null
  };
};

const getProductByBarcode = async (business_id, barcode) => {
  const product = await prisma.products.findFirst({
    where: { business_id, barcode, is_active: true }
  });
  if (!product) {
    const err = new Error(`Product with barcode '${barcode}' not found`);
    err.statusCode = 404;
    throw err;
  }
  return product;
};

const getProductBySku = async (business_id, sku) => {
  const product = await prisma.products.findFirst({
    where: { business_id, sku }
  });
  if (!product) {
    const err = new Error(`Product with SKU '${sku}' not found`);
    err.statusCode = 404;
    throw err;
  }
  return product;
};

const {
  deriveProductCode,
  deriveSizeCode,
  getHighestSequenceFromSkus,
  formatSequence
} = require('../utils/skuGenerator.util');

const createProduct = async (business_id, user_id, data) => {
  const { variants, opening_stock, ...productData } = data;

  return await prisma.$transaction(async (tx) => {
    // Check & resolve duplicate SKU for this business
    let targetSku = data.sku && data.sku.trim();
    if (!targetSku) {
      if (data.has_variants && Array.isArray(variants) && variants.length > 0 && variants[0].sku) {
        // For variant products without custom main SKU, use the derived code or first variant's code
        targetSku = variants[0].sku;
      } else {
        const productCode = deriveProductCode(data, productData.brandName, productData.categoryName);
        targetSku = productCode || `PROD-${Date.now()}`;
      }
    }
    const skuExists = await tx.products.findFirst({
      where: { business_id, sku: targetSku }
    });
    if (skuExists) {
      targetSku = `${targetSku}-${Math.floor(100 + Math.random() * 900)}`;
    }

    // Check barcode uniqueness if provided
    let targetBarcode = data.barcode ? data.barcode.trim() : null;
    if (targetBarcode) {
      const existingWithBarcode = await tx.products.findFirst({
        where: { business_id, barcode: targetBarcode, is_active: true }
      });
      if (existingWithBarcode) {
        const err = new Error(`Barcode '${targetBarcode}' is already registered with product '${existingWithBarcode.name}'.`);
        err.statusCode = 409;
        err.existingProductId = existingWithBarcode.id;
        throw err;
      }
      const existingVarWithBarcode = await tx.product_variants.findFirst({
        where: { barcode: targetBarcode, products: { business_id, is_active: true } },
        include: { products: true }
      });
      if (existingVarWithBarcode) {
        const err = new Error(`Barcode '${targetBarcode}' is already registered with variant of '${existingVarWithBarcode.products?.name}'.`);
        err.statusCode = 409;
        err.existingProductId = existingVarWithBarcode.product_id;
        throw err;
      }
    }

    // Determine supplier name if supplier_id is passed but supplier_name not provided
    let supplierName = data.supplier_name || null;
    if (data.supplier_id && !supplierName) {
      const sup = await tx.suppliers.findFirst({ where: { id: data.supplier_id, business_id } });
      if (sup) supplierName = sup.name;
    }

    const finalDescription = buildProductDescription(data.description, data.supplier_id, supplierName);

    // 1. Create main product
    const product = await tx.products.create({
      data: {
        business_id,
        name: data.name || data.item_name,
        category_id: data.category_id || null,
        brand_id: data.brand_id || null,
        sku: targetSku,
        barcode: data.barcode || null,
        description: finalDescription,
        unit: data.unit || 'PCS',
        pieces_per_unit: data.pieces_per_unit !== undefined ? data.pieces_per_unit : 1,
        supplier_purchase_qty: data.supplier_purchase_qty !== undefined ? data.supplier_purchase_qty : 0,
        hsn_code: data.hsn_code || null,
        gst_percentage: data.gst_percentage !== undefined ? data.gst_percentage : 5,
        mrp: data.mrp !== undefined ? data.mrp : 0,
        manufacturing_price: data.manufacturing_price !== undefined ? data.manufacturing_price : 0,
        purchase_price: data.purchase_price || 0,
        retail_price: data.retail_price || data.price || 0,
        wholesale_price: data.wholesale_price || data.retail_price || 0,
        dealer_price: data.dealer_price || 0,
        minimum_stock: data.minimum_stock || 5,
        has_variants: !!(data.has_variants && Array.isArray(variants) && variants.length > 0),
        is_active: true
      },
      include: {
        brands: true,
        categories: true
      }
    });

    if (data.has_variants && Array.isArray(variants) && variants.length > 0) {
      // Fetch size records if size_ids are provided
      const sizeIds = [...new Set(variants.map(v => v.size_id).filter(Boolean))];
      const sizeRecords = sizeIds.length > 0
        ? await tx.sizes.findMany({ where: { id: { in: sizeIds } } })
        : [];
      const sizeMap = new Map(sizeRecords.map(s => [s.id, s.name]));

      // Query any existing variants for this product to prevent sequence collision
      const existingProdVariants = await tx.product_variants.findMany({
        where: { product_id: product.id },
        select: { sku: true }
      });
      const allBusinessVariants = await tx.product_variants.findMany({
        where: { products: { business_id } },
        select: { sku: true, barcode: true }
      });
      const usedSkusInBusiness = new Set(allBusinessVariants.map(v => (v.sku || '').toUpperCase()));
      const usedBarcodesInBusiness = new Set(allBusinessVariants.map(v => (v.barcode || '').toUpperCase()));

      // In-transaction sequence counters keyed by `sizeCode`
      const sequenceCounters = new Map();

      // Product code segment: e.g. "OTTO-SHIRT"
      const productCode = deriveProductCode(product, product.brands?.name, product.categories?.name);

      for (const vData of variants) {
        const sizeName = vData.size_name || (vData.size_id ? sizeMap.get(vData.size_id) : '') || '';
        const sizeCode = deriveSizeCode(sizeName);

        // Determine next sequence for this product + size
        if (!sequenceCounters.has(sizeCode)) {
          const prefix = `${productCode}-${sizeCode}`;
          const highestSeq = getHighestSequenceFromSkus(
            existingProdVariants.map(v => v.sku),
            prefix
          );
          sequenceCounters.set(sizeCode, highestSeq);
        }

        let currentSeq = sequenceCounters.get(sizeCode);
        let finalSku = vData.sku ? vData.sku.trim().toUpperCase() : null;

        if (!finalSku) {
          // Generate PRODUCTCODE-SIZE-SEQUENCE
          do {
            currentSeq++;
            finalSku = `${productCode}-${sizeCode}-${formatSequence(currentSeq)}`;
          } while (usedSkusInBusiness.has(finalSku));
          sequenceCounters.set(sizeCode, currentSeq);
        }

        usedSkusInBusiness.add(finalSku);

        // Barcode generation: allow multiple variants of the same product to share a custom/scanned barcode;
        // only deduplicate when auto-generating from SKU
        let finalBarcode = vData.barcode ? vData.barcode.trim() : null;
        if (!finalBarcode) {
          finalBarcode = finalSku;
          let barcodeAttempt = 1;
          while (usedBarcodesInBusiness.has(finalBarcode.toUpperCase())) {
            barcodeAttempt++;
            finalBarcode = `${finalSku}-${barcodeAttempt}`;
          }
          usedBarcodesInBusiness.add(finalBarcode.toUpperCase());
        }

        const initVStock = parseFloat(vData.opening_stock || 0);
        const variant = await tx.product_variants.create({
          data: {
            product_id: product.id,
            color_id: vData.color_id || null,
            size_id: vData.size_id || null,
            variant_name: vData.variant_name || null,
            sku: finalSku,
            barcode: finalBarcode,
            pieces_per_unit: vData.pieces_per_unit !== undefined ? vData.pieces_per_unit : (product.pieces_per_unit || 1),
            supplier_purchase_qty: vData.supplier_purchase_qty !== undefined ? vData.supplier_purchase_qty : (product.supplier_purchase_qty || 0),
            mrp: vData.mrp !== undefined ? vData.mrp : (product.mrp || 0),
            manufacturing_price: vData.manufacturing_price !== undefined ? vData.manufacturing_price : (product.manufacturing_price || 0),
            purchase_price: vData.purchase_price || product.purchase_price || 0,
            retail_price: vData.retail_price || product.retail_price || 0,
            wholesale_price: vData.wholesale_price || product.wholesale_price || 0,
            dealer_price: vData.dealer_price || product.dealer_price || 0,
            opening_stock: initVStock,
            current_stock: initVStock
          }
        });

        if (initVStock > 0) {
          await tx.stock_transactions.create({
            data: {
              business_id,
              product_id: product.id,
              variant_id: variant.id,
              transaction_type: 'OPENING',
              quantity: initVStock,
              created_by: user_id || null,
              notes: 'Variant opening stock'
            }
          });
        }
      }
    } else {
      const initStock = parseFloat(opening_stock || data.openingStock || 0);
      if (initStock > 0) {
        await tx.stock_transactions.create({
          data: {
            business_id,
            product_id: product.id,
            transaction_type: 'OPENING',
            quantity: initStock,
            created_by: user_id || null,
            notes: 'Opening stock'
          }
        });
      }
    }

    // Auto-record Supplier Purchase Invoice if supplier and purchase qty/cost are provided
    const supplierPurchaseQty = parseFloat(data.supplier_purchase_qty || 0);
    const purchaseCostPerUnit = parseFloat(data.supplier_price || data.purchase_price || 0);

    if (data.supplier_id && (supplierPurchaseQty > 0 || purchaseCostPerUnit > 0)) {
      try {
        const purQty = supplierPurchaseQty > 0 ? supplierPurchaseQty : (parseFloat(opening_stock || data.openingStock || 1));
        const itemTotal = purQty * purchaseCostPerUnit;
        const purchaseNumber = `PUR-SUP-${Date.now().toString().slice(-6)}`;

        const purchaseRecord = await tx.purchases.create({
          data: {
            business_id,
            supplier_id: data.supplier_id,
            purchase_number: purchaseNumber,
            subtotal: itemTotal,
            grand_total: itemTotal,
            paid_amount: itemTotal,
            balance_amount: 0,
            notes: `Initial purchase during product cataloging for '${product.name}'`,
            created_by: user_id || null
          }
        });

        await tx.purchase_items.create({
          data: {
            purchase_id: purchaseRecord.id,
            product_id: product.id,
            product_name: product.name,
            quantity: purQty,
            unit_price: purchaseCostPerUnit,
            total_amount: itemTotal
          }
        });

        // Also record corresponding supplier ledger transaction
        await tx.supplier_payments.create({
          data: {
            business_id,
            supplier_id: data.supplier_id,
            purchase_id: purchaseRecord.id,
            amount: itemTotal,
            payment_method: 'CASH',
            notes: `Auto-recorded initial product supply: ${product.name}`,
            created_by: user_id || null
          }
        });
      } catch (purErr) {
        console.error('Auto-create purchase record non-fatal warning:', purErr.message);
      }
    }

    await logAudit({
      business_id,
      user_id,
      action: 'PRODUCT_CREATED',
      module: 'PRODUCTS',
      reference_id: product.id,
      new_data: { name: product.name }
    }, tx);

    return await tx.products.findUnique({
      where: { id: product.id },
      include: {
        brands: true,
        categories: true,
        product_variants: {
          include: { colors: true, sizes: true }
        }
      }
    });
  });
};

const updateProduct = async (business_id, id, user_id, data) => {
  const existing = await prisma.products.findFirst({ where: { id, business_id } });
  if (!existing) {
    const err = new Error('Product not found');
    err.statusCode = 404;
    throw err;
  }

  let finalDescription = undefined;
  if (data.description !== undefined || data.supplier_id !== undefined || data.supplier_name !== undefined) {
    const parsed = parseProductDescription(existing.description);
    const targetDesc = data.description !== undefined ? data.description : parsed.description;
    const targetSupId = data.supplier_id !== undefined ? data.supplier_id : parsed.supplier_id;
    let targetSupName = data.supplier_name !== undefined ? data.supplier_name : parsed.supplier_name;

    if (targetSupId && !targetSupName) {
      const sup = await prisma.suppliers.findFirst({ where: { id: targetSupId, business_id } });
      if (sup) targetSupName = sup.name;
    } else if (targetSupId === null) {
      targetSupName = null;
    }
    finalDescription = buildProductDescription(targetDesc, targetSupId, targetSupName);
  }

  return await prisma.products.update({
    where: { id },
    data: {
      name: data.name || existing.name,
      sku: data.sku || existing.sku,
      category_id: data.category_id !== undefined ? data.category_id : existing.category_id,
      brand_id: data.brand_id !== undefined ? data.brand_id : existing.brand_id,
      unit: data.unit || existing.unit,
      pieces_per_unit: data.pieces_per_unit !== undefined ? data.pieces_per_unit : existing.pieces_per_unit,
      supplier_purchase_qty: data.supplier_purchase_qty !== undefined ? data.supplier_purchase_qty : existing.supplier_purchase_qty,
      hsn_code: data.hsn_code !== undefined ? data.hsn_code : existing.hsn_code,
      description: finalDescription !== undefined ? finalDescription : existing.description,
      mrp: data.mrp !== undefined ? data.mrp : existing.mrp,
      manufacturing_price: data.manufacturing_price !== undefined ? data.manufacturing_price : existing.manufacturing_price,
      purchase_price: data.purchase_price !== undefined ? data.purchase_price : existing.purchase_price,
      retail_price: data.retail_price !== undefined ? data.retail_price : existing.retail_price,
      wholesale_price: data.wholesale_price !== undefined ? data.wholesale_price : existing.wholesale_price,
      dealer_price: data.dealer_price !== undefined ? data.dealer_price : existing.dealer_price,
      minimum_stock: data.minimum_stock !== undefined ? data.minimum_stock : existing.minimum_stock
    }
  });
};

const deleteProduct = async (business_id, id, user_id) => {
  const existing = await prisma.products.findFirst({
    where: { id, business_id },
    select: { id: true }
  });
  if (!existing) {
    const err = new Error('Product not found');
    err.statusCode = 404;
    throw err;
  }

  let permanentlyDeleted = false;

  await prisma.$transaction(async (tx) => {
    const [saleRef, purchaseRef, quotationRef] = await Promise.all([
      tx.sale_items.count({ where: { product_id: id } }),
      tx.purchase_items.count({ where: { product_id: id } }),
      tx.quotation_items.count({ where: { product_id: id } })
    ]);

    const hasHistory = saleRef > 0 || purchaseRef > 0 || quotationRef > 0;

    if (!hasHistory) {
      await tx.product_stock.deleteMany({ where: { product_id: id } });
      await tx.stock_transactions.deleteMany({ where: { product_id: id } });
      await tx.product_variants.deleteMany({ where: { product_id: id } });
      await tx.products.deleteMany({ where: { id, business_id } });
      permanentlyDeleted = true;
    } else {
      await tx.product_variants.updateMany({
        where: { product_id: id, products: { business_id } },
        data: { barcode: null }
      });

      await tx.products.updateMany({
        where: { id, business_id },
        data: { is_active: false, barcode: null }
      });
    }
  });

  return {
    message: permanentlyDeleted
      ? 'Product permanently deleted and barcode released successfully'
      : 'Product deactivated and barcode released (historical transactions preserved)'
  };
};

const getVariantsByProductId = async (business_id, productId) => {
  const dbVariants = await prisma.product_variants.findMany({
    where: { product_id: productId },
    include: {
      colors: true,
      sizes: true
    }
  });

  return dbVariants.map(v => ({
    ...v,
    color: v.colors?.name || null,
    size: v.sizes?.name || null,
    current_stock: Number(v.current_stock || 0)
  }));
};

const resolveScannedCode = async (business_id, rawCode, userIdCtx = null, userRoleCtx = 'BILLING_STAFF') => {
  if (!rawCode || !rawCode.trim()) {
    const err = new Error('Barcode / SKU / Unique number is required');
    err.statusCode = 400;
    throw err;
  }
  const code = rawCode.trim();

  // 1. Check product_variants by barcode
  const variantByBarcode = await prisma.product_variants.findFirst({
    where: {
      barcode: code,
      products: { business_id, is_active: true }
    },
    include: {
      colors: true,
      sizes: true,
      products: {
        include: { brands: true, categories: true }
      }
    }
  });

  if (variantByBarcode) {
    const p = variantByBarcode.products;
    return {
      matchType: 'MODERN_VARIANT',
      id: variantByBarcode.id,
      productId: p.id,
      variantId: variantByBarcode.id,
      name: p.name,
      product_name: p.name,
      variant_name: variantByBarcode.variant_name,
      brand: p.brands?.name || null,
      color: variantByBarcode.colors?.name || null,
      size: variantByBarcode.sizes?.name || null,
      sku: variantByBarcode.sku || p.sku,
      barcode: variantByBarcode.barcode || p.barcode,
      unitPrice: Number(variantByBarcode.retail_price || p.retail_price || 0),
      purchasePrice: Number(variantByBarcode.purchase_price || p.purchase_price || 0),
      gstPercentage: Number(p.gst_percentage || 0),
      hsnCode: p.hsn_code || '',
      stockQuantity: Number(variantByBarcode.current_stock || 0),
      unit: p.unit || 'PCS'
    };
  }

  // 2. Check product_variants by SKU
  const variantBySku = await prisma.product_variants.findFirst({
    where: {
      sku: code,
      products: { business_id, is_active: true }
    },
    include: {
      colors: true,
      sizes: true,
      products: {
        include: { brands: true, categories: true }
      }
    }
  });

  if (variantBySku) {
    const p = variantBySku.products;
    return {
      matchType: 'MODERN_VARIANT',
      id: variantBySku.id,
      productId: p.id,
      variantId: variantBySku.id,
      name: p.name,
      product_name: p.name,
      variant_name: variantBySku.variant_name,
      brand: p.brands?.name || null,
      color: variantBySku.colors?.name || null,
      size: variantBySku.sizes?.name || null,
      sku: variantBySku.sku || p.sku,
      barcode: variantBySku.barcode || p.barcode,
      unitPrice: Number(variantBySku.retail_price || p.retail_price || 0),
      purchasePrice: Number(variantBySku.purchase_price || p.purchase_price || 0),
      gstPercentage: Number(p.gst_percentage || 0),
      hsnCode: p.hsn_code || '',
      stockQuantity: Number(variantBySku.current_stock || 0),
      unit: p.unit || 'PCS'
    };
  }

  // 3. Check products by barcode
  const productByBarcode = await prisma.products.findFirst({
    where: { business_id, barcode: code, is_active: true },
    include: { brands: true, categories: true, product_stock: true }
  });

  if (productByBarcode) {
    const stock = productByBarcode.product_stock?.[0]?.quantity || productByBarcode.minimum_stock || 0;
    return {
      matchType: 'MODERN_PRODUCT',
      id: productByBarcode.id,
      productId: productByBarcode.id,
      variantId: null,
      name: productByBarcode.name,
      product_name: productByBarcode.name,
      brand: productByBarcode.brands?.name || null,
      sku: productByBarcode.sku,
      barcode: productByBarcode.barcode,
      unitPrice: Number(productByBarcode.retail_price || 0),
      purchasePrice: Number(productByBarcode.purchase_price || 0),
      gstPercentage: Number(productByBarcode.gst_percentage || 0),
      hsnCode: productByBarcode.hsn_code || '',
      stockQuantity: Number(stock),
      unit: productByBarcode.unit || 'PCS'
    };
  }

  // 4. Check products by SKU
  const productBySku = await prisma.products.findFirst({
    where: { business_id, sku: code, is_active: true },
    include: { brands: true, categories: true, product_stock: true }
  });

  if (productBySku) {
    const stock = productBySku.product_stock?.[0]?.quantity || productBySku.minimum_stock || 0;
    return {
      matchType: 'MODERN_PRODUCT',
      id: productBySku.id,
      productId: productBySku.id,
      variantId: null,
      name: productBySku.name,
      product_name: productBySku.name,
      brand: productBySku.brands?.name || null,
      sku: productBySku.sku,
      barcode: productBySku.barcode,
      unitPrice: Number(productBySku.retail_price || 0),
      purchasePrice: Number(productBySku.purchase_price || 0),
      gstPercentage: Number(productBySku.gst_percentage || 0),
      hsnCode: productBySku.hsn_code || '',
      stockQuantity: Number(stock),
      unit: productBySku.unit || 'PCS'
    };
  }

  // 5. Legacy / Unique number lookup
  const legacyProduct = await prisma.products.findFirst({
    where: {
      business_id,
      is_active: true,
      OR: [
        { sku: { equals: code, mode: 'insensitive' } },
        { barcode: { equals: code, mode: 'insensitive' } },
        { name: { equals: code, mode: 'insensitive' } }
      ]
    },
    include: { brands: true, categories: true }
  });

  if (legacyProduct) {
    return {
      matchType: 'LEGACY',
      id: legacyProduct.id,
      productId: legacyProduct.id,
      variantId: null,
      name: legacyProduct.name,
      product_name: legacyProduct.name,
      uniqueNumber: legacyProduct.sku || legacyProduct.barcode || code,
      unitPrice: Number(legacyProduct.retail_price || 0),
      purchasePrice: Number(legacyProduct.purchase_price || 0),
      gstPercentage: Number(legacyProduct.gst_percentage || 0),
      hsnCode: legacyProduct.hsn_code || '',
      stockQuantity: 999,
      unit: legacyProduct.unit || 'PCS'
    };
  }

  // 6. Barcode not found in database: return not found structure so user can register the product
  return {
    found: false,
    matchType: 'NOT_FOUND',
    barcode: code,
    scannedCode: code,
    message: `Barcode '${code}' is not registered yet.`
  };
};

const addVariant = async (business_id, productId, user_id, varData) => {
  return await prisma.$transaction(async (tx) => {
    // 1. Verify product exists and belongs to this business
    const product = await tx.products.findFirst({
      where: { id: productId, business_id },
      include: { brands: true, categories: true }
    });

    if (!product) {
      const err = new Error('Product not found');
      err.statusCode = 404;
      throw err;
    }

    // 2. Fetch size record if size_id provided
    let sizeName = varData.size_name || '';
    if (!sizeName && varData.size_id) {
      const sizeRecord = await tx.sizes.findFirst({
        where: { id: varData.size_id, business_id }
      });
      if (sizeRecord) sizeName = sizeRecord.name;
    }

    const sizeCode = deriveSizeCode(sizeName);
    const productCode = deriveProductCode(product, product.brands?.name, product.categories?.name);

    // 3. Find highest existing sequence for this product and size
    const existingVariants = await tx.product_variants.findMany({
      where: { product_id: product.id },
      select: { sku: true }
    });
    const prefix = `${productCode}-${sizeCode}`;
    let highestSeq = getHighestSequenceFromSkus(existingVariants.map(v => v.sku), prefix);

    // 4. Check business uniqueness for SKU and barcode
    const allBusinessVariants = await tx.product_variants.findMany({
      where: { products: { business_id } },
      select: { sku: true, barcode: true }
    });
    const usedSkusInBusiness = new Set(allBusinessVariants.map(v => (v.sku || '').toUpperCase()));
    const usedBarcodesInBusiness = new Set(allBusinessVariants.map(v => (v.barcode || '').toUpperCase()));

    let finalSku = varData.sku ? varData.sku.trim().toUpperCase() : null;
    if (!finalSku) {
      do {
        highestSeq++;
        finalSku = `${productCode}-${sizeCode}-${formatSequence(highestSeq)}`;
      } while (usedSkusInBusiness.has(finalSku));
    }

    let finalBarcode = varData.barcode ? varData.barcode.trim() : null;
    if (!finalBarcode) {
      finalBarcode = finalSku;
      let barcodeAttempt = 1;
      while (usedBarcodesInBusiness.has(finalBarcode.toUpperCase())) {
        barcodeAttempt++;
        finalBarcode = `${finalSku}-${barcodeAttempt}`;
      }
    }

    const initStock = parseFloat(varData.opening_stock || 0);

    const variant = await tx.product_variants.create({
      data: {
        product_id: product.id,
        color_id: varData.color_id || null,
        size_id: varData.size_id || null,
        variant_name: varData.variant_name || null,
        sku: finalSku,
        barcode: finalBarcode,
        purchase_price: varData.purchase_price !== undefined ? varData.purchase_price : product.purchase_price || 0,
        retail_price: varData.retail_price !== undefined ? varData.retail_price : product.retail_price || 0,
        wholesale_price: varData.wholesale_price !== undefined ? varData.wholesale_price : product.wholesale_price || 0,
        dealer_price: varData.dealer_price !== undefined ? varData.dealer_price : product.dealer_price || 0,
        opening_stock: initStock,
        current_stock: initStock
      },
      include: {
        colors: true,
        sizes: true
      }
    });

    // Make sure product.has_variants is set to true
    if (!product.has_variants) {
      await tx.products.update({
        where: { id: product.id },
        data: { has_variants: true }
      });
    }

    if (initStock > 0) {
      await tx.stock_transactions.create({
        data: {
          business_id,
          product_id: product.id,
          variant_id: variant.id,
          transaction_type: 'OPENING',
          quantity: initStock,
          created_by: user_id || null,
          notes: 'Variant opening stock'
        }
      });
    }

    await logAudit({
      business_id,
      user_id,
      action: 'VARIANT_CREATED',
      module: 'PRODUCTS',
      reference_id: variant.id,
      new_data: { sku: variant.sku, barcode: variant.barcode }
    }, tx);

    return {
      ...variant,
      color: variant.colors?.name || null,
      size: variant.sizes?.name || null,
      current_stock: Number(variant.current_stock || 0)
    };
  });
};

module.exports = {
  getProducts,
  getProductById,
  getProductByBarcode,
  getProductBySku,
  createProduct,
  updateProduct,
  deleteProduct,
  getVariantsByProductId,
  addVariant,
  resolveScannedCode
};
