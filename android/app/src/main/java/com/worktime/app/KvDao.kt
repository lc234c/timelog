package com.worktime.app

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query

/**
 * KV 表的访问接口。
 *
 * 所有操作都在 Capacitor 插件方法所在的后台线程上执行，
 * 不会触碰主线程，因此无需 Room 的 main-thread 兼容开关。
 *
 * 注意：DAO 方法保持同步（无 suspend），以维持 SqlitePlugin 的调用线程模型不变。
 */
@Dao
interface KvDao {
    @Query("SELECT k, v FROM kv")
    fun getAll(): List<KvEntity>

    @Query("SELECT v FROM kv WHERE k = :k")
    fun get(k: String): String?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    fun put(entity: KvEntity)

    @Query("DELETE FROM kv WHERE k = :k")
    fun delete(k: String)

    @Query("DELETE FROM kv")
    fun clear()
}
