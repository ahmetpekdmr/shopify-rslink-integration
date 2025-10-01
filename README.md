# Shopify-RsLink Automated Inventory & Sales Synchronization

This project demonstrates a resilient, containerized solution for achieving **near real-time inventory and sales synchronization** between a modern e-commerce platform (Shopify) and a proprietary, legacy system (Retail Solutions RsLink) that communicates via SOAP/XML.

The solution ensures product catalog consistency daily and prevents overselling by instantly reporting sales back to the main inventory system.

***

## Project Overview: Reliable Two-Way Data Flow

The integration is divided into two distinct, scheduled jobs running within a single isolated Docker container:

| Job | Direction | Frequency | Goal | Technical Action |
| :--- | :--- | :--- | :--- | :--- |
| **Job 1: Catalog Sync** | RsLink ➡️ Shopify | **Every 24 Hours** | Maintain product catalog (add new items, update details/prices, push master stock level). | Makes bulk **REST API** calls to Shopify based on full **SOAP/XML** product file import. |
| **Job 2: Sales Sync** | Shopify ➡️ RsLink | **Every 5 Minutes** | Report finalized sales back to the ERP system for immediate stock deduction. | Uses **Incremental Polling (REST)** to detect new orders, then executes a **Multi-Step SOAP Transaction** to log the sale. |

***

## Key Technical Achievements

This solution was engineered to overcome specialized challenges inherent in integrating disparate systems:

### 1. Legacy Protocol Bridge (SOAP/XML)

* **SOAP Transaction Handling:** Implemented the three-step sequential flow required by the RsLink API to commit a single sale: `StartTransaction` ➡️ `WriteLines` ➡️ `CommitTransaction`.
* **Data Integrity:** Used Node.js (`xml2js`) to dynamically build and parse proprietary SOAP/XML envelopes for communication, bridging the gap with Shopify's native JSON format.

### 2. Production Hardening & Resilience

* **Dockerized Scheduling:** Deployed the solution inside a portable Linux-based Docker container, ensuring consistent execution on a Windows host (WSL2/Docker Desktop) and automatic recovery upon system reboots (`--restart unless-stopped`).
* **Incremental Polling:** Implemented logic using a **persistent timestamp file** to guarantee **no orders are missed** between the 5-minute intervals, providing high reliability without excessive API usage.
* **Error Defense:** Added robust retry logic and defensive coding around Shopify's paginated REST API calls to prevent the synchronization from crashing due to intermittent network errors or rate limits.

***

## Technical Stack

* **Language:** Node.js (v20+)
* **APIs:** Shopify Admin API (REST), RsLink WebOrder.asmx (SOAP)
* **Libraries:** `axios`, `@shopify/shopify-api`, `xml2js`, `fs/promises`
* **Deployment:** Docker, Linux Cron (`crontab`), Windows 10/11 (WSL2)

***

## Confidentiality Note

All sensitive information, including API tokens, client secrets, and proprietary endpoint credentials, has been removed from this code and replaced with placeholders (e.g., `REPLACE_ME_ADMIN_TOKEN_SHPAT`). Live credentials are handled securely via environmental configuration on the production server.