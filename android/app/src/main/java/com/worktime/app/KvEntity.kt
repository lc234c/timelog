package com.worktime.app

import androidx.room.ColumnInfo
import androidx.room.Entity
import androidx.room.PrimaryKey

/**
 * 原生 SQLite（Room）存储的最小单元：一张 KV 表。
 *
 * 应用层所有持久化数据（打卡记录、请假、加班、薪资配置、WebDAV 配置、各类开关）
 * 都以「键 → JSON 字符串」的形式落在这张表里，替代原先 WebView 内的
 * localStorage + IndexedDB 双存储方案。
 */
@Entity(tableName = "kv")
data class KvEntity(
    @PrimaryKey val k: String,
    @ColumnInfo(name = "v") val v: String?
)
