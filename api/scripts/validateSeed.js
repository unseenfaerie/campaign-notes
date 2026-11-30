// validateSeed.js - Checks value count for each row in seed data

const fs = require('fs');
const path = require('path');

const seedPath = path.join(__dirname, 'seed.js');
const seedContent = fs.readFileSync(seedPath, 'utf8');

// Regex to find each INSERT block
const insertRegex = /INSERT OR IGNORE INTO (\w+) \(([^)]+)\) VALUES([\s\S]*?);\s*`/g;

let foundIssues = false;
let match;
while ((match = insertRegex.exec(seedContent)) !== null) {
  const table = match[1].replace(/^seed_/, '');
  const valuesBlock = match[3];
  const expectedCount = match[2].split(',').length;

  // Split rows, handle multi-line
  const rows = valuesBlock.split(/\),\s*\(/).map(row => {
    // Remove leading/trailing parens and whitespace
    return row.replace(/^\s*\(/, '').replace(/\)\s*$/, '');
  });

  rows.forEach((row, idx) => {
    // Improved regex: matches single-quoted strings (with escaped quotes), NULL, numbers, booleans
    const values = row.match(/'(?:[^']|'')*'|NULL|true|false|\?|-?\d+(?:\.\d+)?/g) || [];
    if (values.length !== expectedCount) {
      foundIssues = true;
      console.log(`Table: ${table}, Row ${idx + 1}: Expected ${expectedCount} values, found ${values.length}`);
      console.log(`  Row: (${row})\n`);
    }
  });
}

if (!foundIssues) {
  console.log('All seed data rows have correct value counts.');
} else {
  console.log('Issues found above. Please fix before seeding.');
}
