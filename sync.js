const axios = require('axios');
const xml2js = require('xml2js');
const { shopifyApi } = require('@shopify/shopify-api');
require('@shopify/shopify-api/adapters/node');
const config = require('./config.js');

// --- Configuration ---
const RS_LINK_URL = config.RS_LINK_URL;
const SHOPIFY_STORE_URL = config.SHOPIFY_STORE_URL; 
const SHOPIFY_ACCESS_TOKEN = config.SHOPIFY_ACCESS_TOKEN;
const SHOPIFY_API_SECRET = config.SHOPIFY_API_SECRET; 
const API_DELAY_MS = config.API_DELAY_MS;
const MAX_API_RETRIES = config.MAX_API_RETRIES;


// --- Shopify Client Setup ---
const shopify = shopifyApi({
  apiVersion: '2025-07',
  isCustomStoreApp: true,
  apiSecretKey: SHOPIFY_API_SECRET,
  adminApiAccessToken: SHOPIFY_ACCESS_TOKEN,
  hostName: SHOPIFY_STORE_URL 
});
const client = new shopify.clients.Rest({
  session: { shop: SHOPIFY_STORE_URL, accessToken: SHOPIFY_ACCESS_TOKEN, id: 'not-needed', state: 'not-needed', isOnline: false }
});

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function getAllShopifyProductsMap() {
  console.log('   - Starting full Shopify product fetch...');
  let products = [];
  let cursor = null;
  const shopifyMapBySku = new Map();
  let retryCount = 0;

  while (true) {
    if (retryCount >= MAX_API_RETRIES) {
        console.error(`Exceeded maximum retry attempts (${MAX_API_RETRIES}). Synchronization cannot complete.`);
        throw new Error("Shopify API pagination failed due to persistent errors.");
    }

    const queryParams = { limit: 250, fields: 'id,variants' };
    if (cursor) { queryParams.page_info = cursor; }

    let response;
    try {
        response = await client.get({ path: 'products', query: queryParams });
    } catch (apiError) {
        console.warn(`Intermittent API error encountered. Retrying in 3 seconds... (${retryCount + 1}/${MAX_API_RETRIES})`);
        console.error("Error details:", apiError.message); 
        retryCount++;
        await delay(3000); 
        continue; 
    }

    if (!Array.isArray(response?.body?.products)) {
        if (!cursor) {
            console.log("Initial fetch returned no products or body invalid. Breaking loop.");
        } else {
            console.log("Pagination complete or invalid product body received on subsequent page. Breaking loop.");
        }
        break;
    }

    products = products.concat(response.body.products);
    retryCount = 0; 

    const rawLinkHeader = response.headers?.link || response.headers?.['Link'];
    const linkHeader = String(rawLinkHeader || ''); 
    
    let nextCursor = null;
    if (linkHeader) {
        const match = linkHeader.match(/<([^>]+)>; rel="next"/);
        if (match && match[1]) {
            try {
                nextCursor = new URL(match[1]).searchParams.get('page_info');
            } catch (e) {
                console.error("Error parsing URL from Link header during pagination:", e.message);
            }
        }
    }
    cursor = nextCursor;

    if (!cursor) { break; }
    
    await delay(API_DELAY_MS); 
  }

  products.forEach(product => {
      product.variants?.forEach(variant => {
          if (variant.sku) {
              shopifyMapBySku.set(variant.sku, { productId: product.id, variantId: variant.id });
          }
      });
  });
  console.log(`   Found ${shopifyMapBySku.size} unique SKUs in Shopify.`);
  return shopifyMapBySku;
}


async function syncProductsToShopify() {
  let productsArray = [];
  try {
    // --- 1. FETCH AND PARSE FROM RSLINK ---
    console.log("1. Fetching products from RsLink...");
    const soapBody = `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><getProductFile xmlns="http://www.retailsolutions.ie/"><SinceLastExport>false</SinceLastExport><pUser></pUser><pPassword></pPassword></getProductFile></soap:Body></soap:Envelope>`;
    const headers = { 'Content-Type': 'text/xml; charset=utf-8', 'SOAPAction': '"http://www.retailsolutions.ie/getProductFile"' };
    const response = await axios.post(RS_LINK_URL, soapBody, { headers: headers });

    const parser = new xml2js.Parser({ explicitArray: false });
    const parsedOuterXml = await parser.parseStringPromise(response.data);
    const innerXmlString = parsedOuterXml['soap:Envelope']['soap:Body'].getProductFileResponse.getProductFileResult;
    const finalProducts = await parser.parseStringPromise(innerXmlString);
    productsArray = Array.isArray(finalProducts.WebProducts.Product) ? finalProducts.WebProducts.Product : [finalProducts.WebProducts.Product];
    console.log(`2. Successfully parsed ${productsArray.length} products from RsLink.`);

    // --- 2. GET EXISTING SHOPIFY PRODUCT MAP ---
    const shopifyMapBySku = await getAllShopifyProductsMap();
    const skusToDelete = new Set(shopifyMapBySku.keys()); 

    // --- 3. CREATE/FIND COLLECTIONS ---
    console.log("3. Creating or finding collections...");
    const departmentSet = new Set(productsArray.map(p => p.Department).filter(Boolean));
    const departmentCollections = {};
    
    for (const department of [...departmentSet]) {
      // 1. Attempt to find existing collection
      let existingCollections;
      try {
        existingCollections = await client.get({ path: 'custom_collections', query: { title: department } });
      } catch (e) {
          console.error(`   - CRITICAL FAILURE: GET /custom_collections failed for '${department}'. Error: ${e.message}`);
          await delay(API_DELAY_MS);
          continue; // Skip this department
      }

      let collectionId;
      const collections = existingCollections.body?.custom_collections;

      if (Array.isArray(collections) && collections.length > 0) {
        collectionId = collections[0].id;
        console.log(`   - Found existing collection for '${department}'. ID: ${collectionId}`);
      } else {
        // 2. If not found, create it
        let newCollection;
        try {
            newCollection = await client.post({ 
              path: 'custom_collections', 
              data: { custom_collection: { title: department } } 
            });
            collectionId = newCollection.body?.custom_collection?.id;
        } catch (e) {
            console.error(`   - CRITICAL FAILURE: POST /custom_collections failed for '${department}'. Error: ${e.message}`);
        }
        
        if (!collectionId) {
             console.error(`   - FATAL: Skipping department '${department}' due to failure to get Collection ID.`);
             continue; 
        }
        console.log(`   - Created new collection for '${department}'. ID: ${collectionId}`);
      }
      departmentCollections[department] = collectionId;
      await delay(API_DELAY_MS);
    }
    
    // --- 4. LOOP AND SYNC PRODUCTS (ADD/UPDATE) ---
    console.log("4. Starting product sync (Add/Update)...");
    let updateCount = 0;
    let createCount = 0;

    for (const rsProduct of productsArray) {
      const sku = rsProduct.Barcode;
      if (!sku) {
          console.warn(`   - WARNING: Skipping product with missing SKU/Barcode: ${rsProduct.Description}`);
          continue;
      }
      const stockLevel = parseInt(rsProduct.StockLevel, 10) || 0;
      const retailPrice = parseFloat(rsProduct.RetailPrice); 
      if (isNaN(retailPrice)) {
          console.warn(`   - WARNING: Skipping product with invalid price: ${rsProduct.Description} (Price: ${rsProduct.RetailPrice})`);
          continue;
      }

      const productData = {
          product: {
              title: rsProduct.Description,
              body_html: rsProduct.ProductNotes || rsProduct.Description,
              vendor: "",
              product_type: rsProduct.Department,
              variants: [
                  {
                      price: retailPrice.toFixed(2),
                      sku: sku,
                      inventory_management: "shopify",
                      inventory_quantity: stockLevel
                  }
              ]
          }
      };

      try {
          if (shopifyMapBySku.has(sku)) {
              // --- UPDATE EXISTING PRODUCT ---
              const { productId, variantId } = shopifyMapBySku.get(sku);
              
              productData.product.id = productId;
              productData.product.variants[0].id = variantId;

              await client.put({ path: `products/${productId}`, data: productData });
              console.log(`   - Updated: ${rsProduct.Description} (SKU: ${sku})`);
              updateCount++;
              
              skusToDelete.delete(sku); 

          } else {
              // --- CREATE NEW PRODUCT ---
              const createdProduct = await client.post({ path: 'products', data: productData });
              
              const productId = createdProduct.body?.product?.id;
              const variantId = createdProduct.body?.product?.variants?.[0]?.id;

              if (!productId || !variantId) {
                  console.error(`     CRITICAL: Failed to retrieve Product/Variant ID after POST for ${sku}. API response was unexpected. (Check SHOPIFY_STORE_URL)`);
                  if (createdProduct.body) {
                      console.error('     Response Body (Partial):', JSON.stringify(createdProduct.body).substring(0, 500) + '...');
                  }
                  await delay(API_DELAY_MS * 2); 
                  continue; 
              }
              
              const collectionId = departmentCollections[rsProduct.Department];

              if (collectionId) {
                await client.post({ path: 'collects', data: { collect: { product_id: productId, collection_id: collectionId } } });
              }
              console.log(`   - Created: ${rsProduct.Description} (SKU: ${sku})`);
              createCount++;
              
              skusToDelete.delete(sku); 
              shopifyMapBySku.set(sku, { productId: productId, variantId: variantId });
          }
          await delay(API_DELAY_MS);

      } catch (e) {
          console.error(`    Failed to sync product: ${rsProduct.Description} (SKU: ${sku}). Reason: ${e.message}`);
          if (e.response && e.response.data) {
             console.error('     Details:', JSON.stringify(e.response.data.errors, null, 2));
          }
          await delay(API_DELAY_MS * 2); 
      }
    }
    
    // --- 5. DELETE PRODUCTS NOT IN RSLINK ---
    console.log("5. Starting product deletion (removing products not found in RsLink)...");
    let deleteCount = 0;
    for (const sku of skusToDelete) { 
        const productInfo = shopifyMapBySku.get(sku); 
        
        if (productInfo && productInfo.productId) {
            try {
                await client.delete({ path: `products/${productInfo.productId}` });
                console.log(`   - Deleted product (ID: ${productInfo.productId}) with SKU: ${sku}`);
                deleteCount++;
                await delay(API_DELAY_MS);
            } catch (e) {
                console.error(`    Failed to delete product with SKU: ${sku} and ID ${productInfo.productId}. Skipping. Reason: ${e.message}`);
                await delay(API_DELAY_MS * 2);
            }
        }
    }
    
    console.log(`6. Daily Sync complete! Created ${createCount}, Updated ${updateCount} items. Deleted ${deleteCount} items. ✅`);

  } catch (error) {
    console.error("--- A critical error occurred during sync ---", error.message);
    if (error.message.includes("Shopify API pagination failed")) {
        throw error;
    }
  }
}

syncProductsToShopify();