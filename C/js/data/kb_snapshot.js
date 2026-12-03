(function (S) {
  'use strict';
  // 内置快照：复制自 SpatioTemporalAgent/spatio_temporal_agent/data/knowledge_items.json（2026-10-27）。
  // 知识库更新后，可在「知识库」页重新加载该文件覆盖。
  S.kbSnapshot = {
    source: 'SpatioTemporalAgent/spatio_temporal_agent/data/knowledge_items.json',
    snapshotDate: '2026-10-27',
    items: [
      { title: 'Haversine 距离公式', description: 'Haversine 公式用于计算地球表面两点之间的球面距离，适用于经纬度坐标求距离的场景。地球平均半径取 6371 公里。', keywords: ['距离', 'haversine', '球面', '两点', '公里', '米', '经纬度', '坐标'] },
      { title: '方位角（Bearing）', description: '方位角是从起点到终点的方向角，以北方向为 0°，顺时针旋转至 360°。常用于判断两点之间的相对方向。', keywords: ['方位角', 'bearing', '方向', '北', '顺时针', '度数'] },
      { title: '终点坐标计算', description: '给定起点坐标、行进距离（米）和方位角（度），可计算终点坐标。适用于轨迹模拟、可达性分析。', keywords: ['终点', 'destination', '轨迹', '距离', '方位角', '坐标'] },
      { title: '点在多边形内判断', description: '射线法（Ray Casting）判断一个点是否位于多边形内部，将每个顶点连射线，统计与水平射线交点数量，奇偶判断内外。', keywords: ['点', '多边形', '包含', '射线法', '内部', 'polygon', 'point'] },
      { title: '多边形面积计算', description: '使用鞋带公式（Shoelace Formula）计算多边形面积。基于经纬度坐标时，采用局部平面近似（米/度 ≈ 111320），精度在中小范围内足够。', keywords: ['面积', '多边形', '鞋带公式', '平方公里', '平方米', 'shoelace'] },
      { title: '边界框重叠判断', description: '两个地理边界框（BBox）的重叠判断：取 min_lat/max_lat/min_lon/max_lon 的交集，若交集有效（min < max）则重叠。常用于空间筛选的第一道快速过滤。', keywords: ['边界框', 'bbox', '重叠', 'overlap', '交集', '空间筛选', 'bounding box'] },
      { title: '圆形缓冲区', description: '以某点为圆心、指定半径生成圆形缓冲区的边界框。纬度方向 1° ≈ 111320 米；经度方向 1° ≈ 111320 * cos(lat) 米。', keywords: ['缓冲区', 'buffer', '半径', '圆形', '米', '周边'] },
      { title: 'GIS 算子调用流程', description: '标准调用流程：1）理解自然语言意图；2）匹配对应算子；3）提取参数；4）调用算子函数；5）格式化结果返回给用户。参数缺失时应向用户追问。', keywords: ['流程', '调用', '算子', '参数', '自然语言', '意图识别', '追问'] },
    ],
  };
})(window.STA = window.STA || {});
