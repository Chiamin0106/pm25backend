const test = require("node:test");
const assert = require("node:assert/strict");

const {
  GROUP_BY,
  SENSOR_DATA_UNIQUE_INDEX,
  buildDuplicateSensorFilter,
  getDuplicateSensorMessage,
  normalizeSensorRow,
} = require("./sensorDataRules");

test("custom analysis only supports month grouping", () => {
  assert.deepEqual(GROUP_BY, ["month"]);
});

test("sensor data unique index prevents duplicate PM2.5 rows", () => {
  assert.deepEqual(SENSOR_DATA_UNIQUE_INDEX.fields, {
    sitename: 1,
    itemengname: 1,
    monitormonth: 1,
  });
  assert.equal(SENSOR_DATA_UNIQUE_INDEX.options.unique, true);
});

test("sensor row normalization trims station and item names", () => {
  assert.deepEqual(
    normalizeSensorRow({
      sitename: " 基隆 ",
      itemengname: " PM2.5 ",
      monitormonth: "202601",
      concentration: "12.5",
      note: "kept",
    }),
    {
      sitename: "基隆",
      itemengname: "PM2.5",
      monitormonth: 202601,
      concentration: 12.5,
      note: "kept",
    }
  );
});

test("duplicate sensor filter compares monitor month numerically", () => {
  assert.deepEqual(
    buildDuplicateSensorFilter({
      sitename: "基隆",
      itemengname: "PM2.5",
      monitormonth: 202601,
    }),
    {
      sitename: "基隆",
      itemengname: "PM2.5",
      $expr: {
        $eq: [
          {
            $convert: {
              input: "$monitormonth",
              to: "int",
              onError: null,
              onNull: null,
            },
          },
          202601,
        ],
      },
    }
  );
});

test("duplicate sensor filter can exclude the current document during update", () => {
  assert.equal(
    buildDuplicateSensorFilter({
      sitename: "基隆",
      itemengname: "PM2.5",
      monitormonth: 202601,
      excludeId: "665f5b4136b987a61a8222a1",
    })._id.$ne.toString(),
    "665f5b4136b987a61a8222a1"
  );
});

test("duplicate sensor message is user facing", () => {
  assert.equal(
    getDuplicateSensorMessage({ sitename: "基隆", monitormonth: 202601 }),
    "基隆 2026年1月已有 PM2.5 資料，請改用編輯更新原資料。"
  );
});
