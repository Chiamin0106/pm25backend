const mongoose = require("mongoose");

const GROUP_BY = ["month"];

const toNumber = (value) => {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

const isValidMonitorMonth = (monthNumber) => {
  const year = Math.floor(monthNumber / 100);//2024/100
  const month = monthNumber % 100;
  return year >= 1900 && year <= 2999 && month >= 1 && month <= 12;
};
//前端這次送進來的新資料
const normalizeSensorRow = (row, index) => {
  const monthNumber = toNumber(row.monitormonth);
  const concentrationNumber = toNumber(row.concentration);
  const sitename = String(row.sitename ?? "").trim();
  const prefix = index === undefined ? "" : `第 ${index + 1} 筆資料：`;

  if (!sitename || monthNumber === null || concentrationNumber === null) {
    throw new Error(`${prefix}sitename、monitormonth、concentration 為必填，且月份與濃度必須是數字`);
  }

  if (!isValidMonitorMonth(monthNumber)) {
    throw new Error(`${prefix}monitormonth 必須是合法年月格式，例如 202601`);
  }

  return {
    ...row,
    sitename,
    itemengname: "PM2.5",
    monitormonth: monthNumber,
    concentration: concentrationNumber,
  };
};
//資料庫裡已經存在的舊資料
const buildDuplicateSensorFilter = ({ sitename, itemengname, monitormonth, excludeId }) => {
  const filter = {
    sitename,
    itemengname,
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
        monitormonth,
      ],
    },
  };
//新增資料時沒有自己的 _id，所以不用 excludeId
  if (excludeId) {
    filter._id = { $ne: new mongoose.Types.ObjectId(excludeId) };
  }

  return filter;
};

const getDuplicateSensorMessage = ({ sitename, monitormonth }) => {
  const year = Math.floor(monitormonth / 100);
  const month = monitormonth % 100;
  return `${sitename} ${year}年${month}月已有 PM2.5 資料，請改用編輯更新原資料。`;
};

module.exports = {
  GROUP_BY,
  buildDuplicateSensorFilter,
  getDuplicateSensorMessage,
  normalizeSensorRow,
  toNumber,
};
