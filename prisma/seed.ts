import * as dotenv from "dotenv";
dotenv.config();

import { PrismaClient } from "@prisma/client";
import { faker } from "@faker-js/faker";

const prisma = new PrismaClient();

const CATEGORIES = [
  "Electronics",
  "Apparel",
  "Books",
  "Home & Kitchen",
  "Computers",
  "Accessories",
  "Sports",
  "Beauty",
];

const BRANDS = ["Sony", "Samsung", "Nike", "HP", "Adidas", "Logitech", "Apple", "Dell"];

const PRICE_RANGES: Array<[number, number]> = [
  [10, 50],
  [50, 150],
  [150, 500],
  [500, 2000],
];

// Helper to randomly pick attribute sets based on category
function randomAttributes(category: string): Record<string, any> {
  switch (category) {
    case "Electronics":
    case "Computers":
      return {
        color: faker.helpers.arrayElement(["Black", "Silver", "White"]),
        memory: faker.helpers.arrayElement(["8GB", "16GB", "32GB", "64GB"]),
        weight: `${faker.number.int({ min: 1, max: 5 })}kg`,
      };
    case "Apparel":
      return {
        color: faker.helpers.arrayElement(["Red", "Blue", "Green", "Black"]),
        size: faker.helpers.arrayElement(["S", "M", "L", "XL"]),
        material: faker.helpers.arrayElement(["Cotton", "Silk", "Wool"]),
      };
    case "Home & Kitchen":
      return {
        material: faker.helpers.arrayElement(["Wood", "Metal", "Plastic"]),
        color: faker.helpers.arrayElement(["Brown", "Beige", "White"]),
        weight: `${faker.number.int({ min: 1, max: 10 })}kg`,
      };
    default:
      return {
        color: faker.helpers.arrayElement(["Red", "Blue"]),
        size: faker.helpers.arrayElement(["One Size", "M", "L"]),
      };
  }
}

async function main() {
  console.log("Seeding database...");

  // Upsert brands
  const brandRecords = await Promise.all(
    BRANDS.map((name) =>
      prisma.brand.upsert({
        where: { name },
        update: {},
        create: { name },
      })
    )
  );
  const brandMap = new Map(brandRecords.map((b) => [b.name, b]));

  // Upsert categories
  const categoryRecords = await Promise.all(
    CATEGORIES.map((name) =>
      prisma.category.upsert({
        where: { name },
        update: {},
        create: { name },
      })
    )
  );
  const categoryMap = new Map(categoryRecords.map((c) => [c.name, c]));

  // Generate 700 products
  const PRODUCT_COUNT = 700;

  for (let i = 0; i < PRODUCT_COUNT; i++) {
    // Pick random category for attribute shaping
    const categorySample = faker.helpers.arrayElement(CATEGORIES);
    // Pick 1-3 categories to associate with the product
    const categoriesForProduct = faker.helpers.arrayElements(CATEGORIES, faker.number.int({ min: 1, max: 3 }));

    // Ensure the selected categories actually exist in map (defensive)
    const validCategories = categoriesForProduct.filter((c) => {
      const exists = categoryMap.has(c);
      if (!exists) {
        console.warn(`Warning: category "${c}" not found in categoryMap, skipping it.`);
      }
      return exists;
    });

    if (validCategories.length === 0) {
      console.warn(`Skipping product ${i} because no valid categories were selected.`);
      continue;
    }

    // Pick brand, fallback if weird
    const brandSample = faker.helpers.arrayElement(BRANDS);
    const brandObj = brandMap.get(brandSample);
    if (!brandObj) {
      console.warn(`Brand "${brandSample}" missing, defaulting to first brand.`);
    }

    const price =
      faker.number.float({
        min: 5,
        max: 1500,
        fractionDigits: 2,
      }) || 100;

    const attributes = randomAttributes(categorySample);

    try {
      await prisma.product.create({
        data: {
          name: faker.commerce.productName() + ` ${i}`,
          description: faker.commerce.productDescription(),
          price: parseFloat(price.toFixed(2)),
          imageUrl: `https://picsum.photos/seed/${faker.string.alpha(8)}/300/300`,
          brand: {
            connect: { name: brandObj?.name || brandRecords[0].name },
          },
          productCategories: {
            create: validCategories.map((c) => ({
              category: {
                connect: { name: c },
              },
            })),
          },
          attributes,
        },
      });
    } catch (err) {
      console.error(`Failed creating product ${i}:`, (err as any).message || err);
    }

    if ((i + 1) % 100 === 0) {
      console.log(`Created ${i + 1} products`);
    }
  }

  console.log("Seeding completed.");
}

main()
  .catch((e) => {
    console.error("Seed failed:", e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
