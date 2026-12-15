package com.worktime.app

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONArray
import org.json.JSONObject

/**
 * 原生 SQLite（Room）存储桥接插件。
 *
 * Web 端通过一个同步内存缓存层（js/02-storage.js）调用本插件完成持久化。
 * 本插件只暴露与「键 → JSON 字符串」模型匹配的少量通用方法，
 * 不感知任何业务字段，保证存储层与业务彻底解耦。
 *
 * 线程：Capacitor 的 @PluginMethod 在后台线程池执行，Room 的严格主线程检查不会被触发。
 */
@CapacitorPlugin(name = "SqlitePlugin")
class SqlitePlugin : Plugin() {

    private fun db(): AppDatabase = AppDatabase.get(getContext())

    /** 全量读取，返回 { items: [ { key, value } ] } */
    @PluginMethod
    fun getAll(call: PluginCall) {
        try {
            val all = db().kvDao().getAll()
            val ret = JSObject()
            val arr = JSONArray()
            if (all != null) {
                for (e in all) {
                    val o = JSObject()
                    o.put("key", e.k)
                    o.put("value", e.v ?: "")
                    arr.put(o)
                }
            }
            ret.put("items", arr)
            call.resolve(ret)
        } catch (e: Exception) {
            call.reject("getAll failed: " + e.message, e)
        }
    }

    /** 单键读取，返回 { value }（不存在时为 null） */
    @PluginMethod
    fun get(call: PluginCall) {
        try {
            val k = call.getString("key", "") ?: ""
            val v = db().kvDao().get(k)
            val ret = JSObject()
            ret.put("value", v)
            call.resolve(ret)
        } catch (e: Exception) {
            call.reject("get failed: " + e.message, e)
        }
    }

    /** 单键写入，value 为字符串（JSON 已序列化） */
    @PluginMethod
    fun set(call: PluginCall) {
        try {
            val k = call.getString("key", "") ?: ""
            val v = call.getString("value", "") ?: ""
            db().kvDao().put(KvEntity(k, v))
            call.resolve()
        } catch (e: Exception) {
            call.reject("set failed: " + e.message, e)
        }
    }

    /** 批量写入/删除。items: [ { key, value } ]，value 为 null 表示删除该键 */
    @PluginMethod
    fun setMany(call: PluginCall) {
        try {
            val dao = db().kvDao()
            val items = call.getArray("items")
            if (items != null) {
                for (i in 0 until items.length()) {
                    val o = items.optJSONObject(i) ?: continue
                    val k = o.optString("key", "")
                    if (k.isEmpty()) continue
                    if (o.isNull("value") || !o.has("value")) {
                        dao.delete(k)
                    } else {
                        dao.put(KvEntity(k, o.optString("value", "")))
                    }
                }
            }
            call.resolve()
        } catch (e: Exception) {
            call.reject("setMany failed: " + e.message, e)
        }
    }

    /** 删除单键 */
    @PluginMethod
    fun remove(call: PluginCall) {
        try {
            val k = call.getString("key", "") ?: ""
            db().kvDao().delete(k)
            call.resolve()
        } catch (e: Exception) {
            call.reject("remove failed: " + e.message, e)
        }
    }

    /** 清空整张表 */
    @PluginMethod
    fun clear(call: PluginCall) {
        try {
            db().kvDao().clear()
            call.resolve()
        } catch (e: Exception) {
            call.reject("clear failed: " + e.message, e)
        }
    }
}
