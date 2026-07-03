const express = require("express");//建立 API 伺服器，例如 GET /api/stations
const cors = require("cors");//允許前端呼叫後端API
const mongoose = require("mongoose");
const {
  GROUP_BY,
  buildDuplicateSensorFilter,
  getDuplicateSensorMessage,
  normalizeSensorRow,
  toNumber,
} = require("./sensorDataRules");

const app = express();
const PORT =  3000;
const MONGO_URI = process.env.MONGO_URI || "mongodb://localhost:27017/Lab";

app.use(cors());

app.use(express.json({ limit: "10mb" }));//允許前端資料json

mongoose
  .connect(MONGO_URI)
  .then(() => console.log("MongoDB connected: Lab database is ready."))
  .catch((err) => console.error("MongoDB connection error:", err));

const mixed = mongoose.Schema.Types.Mixed;

const sensorDataSchema = new mongoose.Schema(
  {
    sitename: String,
    itemengname: String,
    monitormonth: mixed,
    concentration: mixed,
  },
  { versionKey: false, strict: false }  // 允許資料有 Schema 沒定義的欄位
);

const chartSchema = new mongoose.Schema(
  {
    chartName: { type: String, required: true, trim: true }, //圖表名稱，必填，字串，會去掉前後空白。
    chartType: { type: String, required: true, trim: true },
    selectedStation: { type: String, trim: true, default: "" },
    itemengname: { type: String, trim: true, default: "PM2.5" },
    groupBy: { type: String, enum: GROUP_BY, default: "month" },
    startYear: { type: Number, default: 2024 },
    startMonth: { type: Number, default: 1 },
    endYear: { type: Number, default: 2026 },
    endMonth: { type: Number, default: 12 },
    query: { type: mixed, default: {} },//保存當時查詢條件。
    resultSnapshot: { type: mixed, default: null },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  { versionKey: false, collection: "charts" }
);

// 指向air_quality  chartSchemae格式
const SensorData = mongoose.model("SensorData", sensorDataSchema, "air_quality");
const Chart = mongoose.model("Chart", chartSchema, "charts");


const sendError = (res, status, message, extra = {}) => {
  res.status(status).json({ message, ...extra });
};

const handleApiError = (res, error, fallbackMessage) => {
  console.error(error);
  const message = error.message || fallbackMessage;
  const status = error.statusCode|| (message.includes("格式錯誤") || message.includes("必填") || message.includes("只接受") || message.includes("無效") ? 400 : 500);
  sendError(res, status, message);
};

const requireObjectId = (id, label) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    const error = new Error(`無效的${label} ID`);
    error.statusCode = 400;
    throw error;
  }
  return id;
};
//確認空氣品質資料是唯一的
const ensureUniqueSensorData = async (sensorRow, excludeId) => {
  const duplicatedData = await SensorData.findOne(buildDuplicateSensorFilter({ ...sensorRow, excludeId }));

  if (duplicatedData) {
    const error = new Error(getDuplicateSensorMessage(sensorRow));
    error.statusCode = 409;
    throw error;
  }
};
const requireMonthRange = (startYear, startMonth, endYear, endMonth) => {
  const start = toNumber(startYear);
  const end = toNumber(endYear);
  const startMonthNumber = toNumber(startMonth);
  const endMonthNumber = toNumber(endMonth);

  if (
    start === null ||
    end === null ||
    startMonthNumber === null ||
    endMonthNumber === null ||
    startMonthNumber < 1 ||
    startMonthNumber > 12 ||
    endMonthNumber < 1 ||
    endMonthNumber > 12
  ) {
    throw new Error("年月格式錯誤，月份必須是 1 到 12");
  }

  const startPeriod = start * 100 + startMonthNumber;
  const endPeriod = end * 100 + endMonthNumber;

  if (startPeriod > endPeriod) {
    throw new Error("起始年月不能大於結束年月");
  }

  return {
    start,
    startMonth: startMonthNumber,
    end,
    endMonth: endMonthNumber,
    startPeriod,
    endPeriod,
  };
};

const parseTrendYears = (years, availableYears) => {
  if (!availableYears.length) throw new Error("此測站沒有可比較的年份資料");
//沒年
  if (!years) {
    if (availableYears.includes(2024) && availableYears.includes(2025)) return [2024, 2025];
    return availableYears.slice(-2);//取陣列最後兩筆
  }

  const selectedYears = [...new Set(
    String(years)
      .split(",")//用逗號切開
      .map((year) => toNumber(year.trim()))
  )].sort((a, b) => a - b);

  if (
    selectedYears.length < 1 ||
    selectedYears.length > 2 ||
    selectedYears.some((year) => year === null || !availableYears.includes(year))
  ) {
    throw new Error(`years 只能選資料庫中存在的 1 到 2 個年份，可用年份：${availableYears.join("、")}`);
  }

  return selectedYears;
};

const numericFieldsStages = [
  {
    $addFields: {
      monitorMonthNumber: {
        $convert: { input: "$monitormonth", to: "int", onError: null, onNull: null },
      },
      concentrationNumber: {
        $convert: { input: "$concentration", to: "double", onError: null, onNull: null },
      },
    },
  },
];

const getAvailableYears = async ({ sitename, itemengname = "PM2.5" } = {}) => {
  const rows = await SensorData.aggregate([
    { $match: { itemengname, ...(sitename ? { sitename } : {}) } },
    ...numericFieldsStages,
    { $match: { monitorMonthNumber: { $ne: null } } },
    {
      $addFields: {
        year: { $floor: { $divide: ["$monitorMonthNumber", 100] } },
      },
    },
    { $group: { _id: "$year" } },
    { $sort: { _id: 1 } },
    { $project: { _id: 0, year: "$_id" } },
  ]);
  return rows.map((row) => row.year);
};

//這是拆解年月的共用 stage。
const datePartsStages = [
  {
    $addFields: {
      year: { $floor: { $divide: ["$monitorMonthNumber", 100] } },//floor(202501 / 100) 無條捨去
      month: { $mod: ["$monitorMonthNumber", 100] },//202501 % 100
    },
  },
];

function buildPeriodLabel(row) {
  return `${row.year}年${row.month}月`;
}
/* 
1. $match：先篩 PM2.5，若有 sitename 則篩指定測站
2. $addFields：把 monitormonth 和 concentration 轉成數字
3. $match：篩年份範圍，排除無效濃度
4. $addFields：拆出 year、month
5. $group：依年份、月份分組，計算平均濃度與資料筆數
6. $sort：依年份、月份排序
7. $project：整理輸出欄位，隱藏 _id，四捨五入平均值
*/

function customPipeline({ sitename, itemengname = "PM2.5", startYear = 2024, startMonth = 1, endYear = 2026, endMonth = 12 }) {
  const startPeriod = startYear * 100 + startMonth;
  const endPeriod = endYear * 100 + endMonth;
  const groupId = { year: "$year", month: "$month" };
  const sort = { "_id.year": 1, "_id.month": 1 };
  const project = {
    _id: 0,
    year: "$_id.year",
    month: "$_id.month",
    avgConcentration: { $round: ["$avgConcentration", 2] },
    dataCount: 1,
  };
  return [
    //1. $match：先篩 PM2.5，若有 sitename 則篩指定測站
    { $match: { itemengname, ...(sitename ? { sitename } : {}) } },
    ...numericFieldsStages,//插入 轉數字 月份
    {
      $match: {
        monitorMonthNumber: { $gte: startPeriod, $lte: endPeriod }, //例如 202402 到 202502
        concentrationNumber: { $ne: null }, //去除空直 not equal
      },
    },
    ...datePartsStages,//插入年、月概念，例如 2024年1月一組
    { $group: { _id: groupId, avgConcentration: { $avg: "$concentrationNumber" }, dataCount: { $sum: 1 } } },
    { $sort: sort },
    { $project: project },
  ];
}

//從 SensorData 取出不重複 sitename。
app.get("/api/stations", async (req, res) => {
  try {
    const stations = await SensorData.distinct("sitename");
    stations.sort((a, b) => String(a).localeCompare(String(b), "zh-Hant")); //中文排序
    res.json(stations);
  } catch (error) {
    handleApiError(res, error, "取得測站資料失敗");
  }
});
// getAvailableYears觀測是否有年份
app.get("/api/years", async (req, res) => {
  try {
    const years = await getAvailableYears({ sitename: req.query.sitename });
    res.json(years);
  } catch (error) {
    handleApiError(res, error, "取得年份資料失敗");
  }
});

//呼叫 normalizeSensorRow 驗證 req.body，並新增到 air_quality。 
app.post("/api/sensor-data", async (req, res) => {
  try {
    const sensorRow = normalizeSensorRow(req.body);
    await ensureUniqueSensorData(sensorRow);

    const createdData = await SensorData.create(sensorRow);
    res.status(201).json(createdData);
  } catch (error) {
    handleApiError(res, error, "新增空氣品質資料失敗");
  }
});
//資料維護表格
app.get("/api/sensor-data", async (req, res) => {
  try {
    const { sitename, startYear = "2024", startMonth = "1", endYear = "2026", endMonth = "12" } = req.query;//預設
    const range = requireMonthRange(startYear, startMonth, endYear, endMonth);

    const rows = await SensorData.aggregate([
      { $match: { itemengname: "PM2.5", ...(sitename ? { sitename } : {}) } },
      ...numericFieldsStages,
      {
        $match: {
          monitorMonthNumber: { $gte: range.startPeriod, $lte: range.endPeriod },
          concentrationNumber: { $ne: null },
        },
      },
      { $sort: { sitename: 1, monitorMonthNumber: 1 } },
      {
        $project: {
          _id: 1,
          sitename: 1,
          itemengname: 1,
          monitormonth: "$monitorMonthNumber",
          concentration: "$concentrationNumber",
        },
      },
    ]);

    res.json(rows);
  } catch (error) {
    handleApiError(res, error, "取得空氣品質資料失敗");
  }
});
//更新的空氣品質資料
app.put("/api/sensor-data/:id", async (req, res) => {
  try {
    const id = requireObjectId(req.params.id, "資料");

    const existingData = await SensorData.findById(id);
    if (!existingData || existingData.itemengname !== "PM2.5") {
      return sendError(res, 404, "找不到要更新的空氣品質資料");
    }

    const sensorRow = normalizeSensorRow(req.body);
    await ensureUniqueSensorData(sensorRow, id);

    const updatedData = await SensorData.findByIdAndUpdate(
      id,
      sensorRow,
      { new: true, runValidators: true }//回傳更新後資料 ，驗證sechema格式
    );

    res.json(updatedData);
  } catch (error) {
    handleApiError(res, error, "更新空氣品質資料失敗");
  }
});

app.delete("/api/sensor-data/:id", async (req, res) => {
  try {
    const id = requireObjectId(req.params.id, "資料");

    const existingData = await SensorData.findById(id);
    if (!existingData || existingData.itemengname !== "PM2.5") {
      return sendError(res, 404, "找不到要刪除的空氣品質資料");
    }

    const deletedData = await SensorData.findByIdAndDelete(id);
    res.json({ message: "空氣品質資料已刪除", deletedData });
  } catch (error) {
    handleApiError(res, error, "刪除空氣品質資料失敗");
  }
});
//月份
app.get("/api/analysis/custom", async (req, res) => {
  try {
    const { sitename, startYear = "2024", startMonth = "1", endYear = "2026", endMonth = "12" } = req.query;
    const itemengname = "PM2.5";
    const groupBy = "month";

    const range = requireMonthRange(startYear, startMonth, endYear, endMonth);
    const rows = await SensorData.aggregate(customPipeline({
      sitename,
      itemengname,
      startYear: range.start,
      startMonth: range.startMonth,
      endYear: range.end,
      endMonth: range.endMonth,
    }));

    res.json({
      sitename: sitename || "全部測站",
      itemengname,
      groupBy,
      startYear: range.start,
      startMonth: range.startMonth,
      endYear: range.end,
      endMonth: range.endMonth,
      labels: rows.map((row) => buildPeriodLabel(row)),//圖表 X 軸文字，例如 2025年1月。
      data: rows.map((row) => row.avgConcentration),//平均濃度陣列，適合直接畫圖。
      rows,// year、month、avgConcentration、dataCount。
    });
  } catch (error) {
    handleApiError(res, error, "取得月份查詢資料失敗");
  }
});
//年度
app.get("/api/analysis/trend", async (req, res) => {
  try {
    const { sitename, years } = req.query;
    if (!sitename) return sendError(res, 400, "請提供 sitename query 參數");
    const availableYears = await getAvailableYears({ sitename });
    const selectedYears = parseTrendYears(years, availableYears);

    const rows = await SensorData.aggregate(customPipeline({
      sitename,
      startYear: Math.min(...selectedYears),//防止查詢範圍就反了。
      endYear: Math.max(...selectedYears),
    }));
    const datasets = selectedYears.map((year) => ({ 
    label: `${year} PM2.5 平均濃度`,
    year, 
    data: Array(12).fill(null) 
    }));

    rows.forEach((row) => {
      //先找到同年份的 dataset。
      const dataset = datasets.find((item) => item.year === row.year);
      //把平均濃度放進對應月份位置。
      if (dataset && row.month >= 1 && row.month <= 12) dataset.data[row.month - 1] = row.avgConcentration;
    });

    res.json({
      sitename,
      labels: Array.from({ length: 12 }, (_, index) => `${index + 1}月`),//
      datasets,
    });
  } catch (error) {
    handleApiError(res, error, "取得趨勢分析資料失敗");
  }
});
//新增圖表紀錄
app.post("/api/charts", async (req, res) => {
  try {
    const chart = await Chart.create({ ...req.body, updatedAt: new Date() });
    res.status(201).json(chart);
  } catch (error) {
    handleApiError(res, error, "新增圖表紀錄失敗");
  }
});
//讀取全部圖表紀錄 新到舊
app.get("/api/charts", async (req, res) => {
  try {
    res.json(await Chart.find().sort({ createdAt: -1 }));
  } catch (error) {
    handleApiError(res, error, "取得圖表紀錄失敗");
  }
});
app.delete("/api/charts/:id", async (req, res) => {
  try {
    const id = requireObjectId(req.params.id, "圖表");
    const deletedChart = await Chart.findByIdAndDelete(id);
    if (!deletedChart) return sendError(res, 404, "找不到要刪除的圖表紀錄");
    res.json({ message: "圖表紀錄已刪除", deletedChart });
  } catch (error) {
    handleApiError(res, error, "刪除圖表紀錄失敗");
  }
});

app.listen(PORT, () => {
  console.log(`server is running on http://localhost:${PORT}`);
});
