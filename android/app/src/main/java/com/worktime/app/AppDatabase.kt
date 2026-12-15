package com.worktime.app

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase

/**
 * Room 数据库单例。
 *
 * 库名固定为 worktime.sqlite，随 App 私有目录走，卸载即清除；
 * 不使用外部存储，也不申请任何权限。
 *
 * fallbackToDestructiveMigration：版本升级时若 schema 不兼容直接重建，
 * 本应用数据全部可重新生成（或云端可恢复），无需复杂迁移。
 */
@Database(entities = [KvEntity::class], version = 1, exportSchema = false)
abstract class AppDatabase : RoomDatabase() {
    abstract fun kvDao(): KvDao

    companion object {
        @Volatile
        private var INSTANCE: AppDatabase? = null

        fun get(context: Context): AppDatabase {
            return INSTANCE ?: synchronized(AppDatabase::class) {
                INSTANCE ?: run {
                    val appCtx = context.applicationContext
                    val instance = Room.databaseBuilder(appCtx, AppDatabase::class.java, "worktime.sqlite")
                        .fallbackToDestructiveMigration()
                        .build()
                    INSTANCE = instance
                    instance
                }
            }
        }
    }
}
