import { PRODUCT_NAME } from "../../src/shared/product-name";
import "dotenv/config";

import { readDatabaseEnvironment } from "../../src/config/environment";
import { verifyCurrentSchema } from "./database-support";

const { DATABASE_URL } = readDatabaseEnvironment();

await verifyCurrentSchema(DATABASE_URL);
console.info(`${PRODUCT_NAME} current schema verified.`);
