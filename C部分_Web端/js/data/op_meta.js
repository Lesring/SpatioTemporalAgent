/* 算子元数据：中文名、分类、示例问法和知识库别名。
 *
 * 【自主实现】
 * 16 个算子的展示信息与匹配别名，新增算子时同步维护。
 *
 * 【第三方依赖】
 * 无；数据由项目维护。
 */
(function (S) {
  'use strict';

  // 算子的中文名 / 分类 / 示例问法 / 知识库匹配别名。新增算子未登记时会按名称自动兜底。
  const OPS = {
    resolve_place: { zh: '地名解析', cat: '地名', example: '解析武汉大学的地理坐标。', aliases: ['地名解析', '地理编码', 'gazetteer', 'geocod', 'nominatim', '坐标解析'] },
    haversine_distance: { zh: '球面距离', cat: '空间', example: '计算上海到北京的球面距离，并用公里表示。', aliases: ['haversine', '球面距离', '大圆距离', '两点距离', '两点间距离'] },
    bearing: { zh: '方位角', cat: '空间', example: '从北京到成都的方位角是多少？', aliases: ['方位角', 'bearing', '航向角'] },
    destination_point: { zh: '终点推算', cat: '空间', example: '从武汉大学出发，沿正东方向走 3 公里，会到达哪里？', aliases: ['终点', 'destination', '目的地', '推算'] },
    point_in_polygon: { zh: '点在多边形内', cat: '空间', example: '判断点(31.25, 121.45)是否在多边形[[31.2,121.4],[31.2,121.5],[31.3,121.5],[31.3,121.4]]内部。', aliases: ['点在多边形', '射线法', '点面关系', 'ray casting', '包含判断'] },
    polygon_area: { zh: '多边形面积', cat: '空间', example: '计算多边形[[31.2,121.4],[31.2,121.5],[31.3,121.5],[31.3,121.4]]的面积。', aliases: ['多边形面积', '鞋带', 'shoelace', '面积计算'] },
    bounding_box_overlap: { zh: '边界框重叠', cat: '空间', example: '边界框A：纬度 31.0–32.0、经度 121.0–122.0；边界框B：纬度 31.5–32.5、经度 121.5–122.5。两者是否重叠？', aliases: ['边界框', 'bbox', 'bounding box', '重叠判断'] },
    buffer_circle: { zh: '圆形缓冲区', cat: '空间', example: '以上海为圆心，生成半径5000米的缓冲区。', aliases: ['缓冲区', 'buffer', '圆形缓冲'] },
    nearest_point: { zh: '最近点', cat: '空间', example: '目标点(30.54,114.36)，候选点有A(30.55,114.37)、B(30.60,114.30)、C(30.50,114.40)，哪个距离目标最近？', aliases: ['最近点', 'nearest', '最近邻'] },
    polygon_centroid: { zh: '多边形质心', cat: '空间', example: '求多边形[[30.5,114.2],[30.5,114.4],[30.7,114.4],[30.7,114.2]]的质心坐标。', aliases: ['质心', 'centroid', '形心'] },
    line_length: { zh: '折线长度', cat: '空间', example: '计算折线[[31.23,121.47],[30.27,120.15],[32.06,118.78]]的总长度。', aliases: ['折线', '线长', '路径长度', '折线长度'] },
    angle_between: { zh: '夹角', cat: '空间', example: '以(30.5,114.3)为顶点，计算它到(30.6,114.3)和(30.5,114.4)两点的夹角。', aliases: ['夹角', '角度差', 'angle between'] },
    temporal_distance: { zh: '时间间隔', cat: '时间', example: '计算 2026-10-01 08:30:00 与 2026-10-03 18:00:00 之间的时间间隔。', aliases: ['时间间隔', '时间差', '时间距离', 'temporal'] },
    timezone_convert: { zh: '时区换算', cat: '时间', example: '把北京时间 2026-10-18 08:00 换算成伦敦时间。', aliases: ['时区', 'timezone', '时间换算'] },
    time_range_filter: { zh: '时间范围过滤', cat: '时间', example: '有四个事件：[{"time":"2026-10-18T08:00:00","name":"A"},{"time":"2026-10-18T10:30:00","name":"B"},{"time":"2026-10-18T13:00:00","name":"C"},{"time":"2026-10-18T11:45:00","name":"D"}]，筛选出 2026-10-18T09:00:00 到 2026-10-18T12:00:00 之间的事件。', aliases: ['时间范围', '时间过滤', '时间筛选', '范围过滤'] },
    time_series_resample: { zh: '时序重采样', cat: '时间', example: '时间序列 times=["2026-10-18T00:00:00","2026-10-18T00:30:00","2026-10-18T01:00:00","2026-10-18T01:30:00"]，values=[1,3,5,7]，按 1 小时重采样并求均值。', aliases: ['重采样', 'resample', '时间序列', '时序'] },
  };

  const CAT_COLOR = { 空间: '#4361ee', 时间: '#0d9488', 地名: '#d97706', 其他: '#64748b' };

  S.opMeta = OPS;
  S.catColor = CAT_COLOR;
  S.opInfo = name => {
    const m = OPS[name];
    if (m) return { name, ...m };
    const cat = /^(time|temporal|tz|timezone|datetime)/.test(name || '') ? '时间' : /place|geocode/.test(name || '') ? '地名' : '空间';
    return { name, zh: name, cat, example: '', aliases: [] };
  };

  S.palette = ['#4361ee', '#0d9488', '#f59e0b', '#7c3aed', '#db2777', '#0891b2', '#12a05c', '#e5484d', '#94a3b8'];
  S.colors = { primary: '#4361ee', green: '#12a05c', red: '#e5484d', amber: '#f59e0b', violet: '#7c3aed', cyan: '#0891b2', gray: '#94a3b8', teal: '#0d9488', pink: '#db2777' };
})(window.STA = window.STA || {});
