package com.worktime.app

import android.util.Base64
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.ConnectException
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URI
import java.net.UnknownHostException
import java.nio.charset.StandardCharsets
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.ArrayList
import java.util.Collections
import java.util.Date
import java.util.Locale
import java.io.ByteArrayInputStream
import java.net.URLDecoder
import java.text.SimpleDateFormat
import javax.xml.parsers.DocumentBuilder
import javax.xml.parsers.DocumentBuilderFactory
import org.json.JSONArray
import org.w3c.dom.Element
import javax.net.ssl.SNIHostName
import javax.net.ssl.SNIServerName
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLException
import javax.net.ssl.SSLParameters
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

/**
 * WebDAV 云端备份插件（配置 / 测试连接 / 上传 / 下载）
 *
 * 为什么必须走原生而不是 WebView fetch：
 *  - WebDAV 依赖 PROPFIND / MKCOL 等非标准 HTTP 动词，服务端几乎不会为它们返回 CORS 头，
 *    浏览器同源策略会直接拦截预检；
 *  - capacitor.config.json 的 allowMixedContent 只作用于 WebView，并不放行 fetch 到 http://。
 *  原生网络栈不受同源策略约束，因此是本功能唯一可行路径。
 *
 * 为什么用裸 Socket 而不用 HttpURLConnection：
 *  Android 的 HttpURLConnection 在 setRequestMethod 处硬性校验方法名，只接受
 *  OPTIONS / GET / HEAD / POST / PUT / DELETE / TRACE / PATCH 这 8 个，
 *  传入 PROPFIND 会直接抛 ProtocolException。而 MKCOL 同样不在白名单内。
 *  （OkHttp 本身支持自定义方法，但引入它需改 Gradle 依赖且体积明显变大，
 *    而自己实现 HTTP/1.1 请求编解码在本场景只有几百行且完全可控。）
 *  故此处直接用 Socket / SSLSocket 手写 HTTP/1.1 报文。
 *
 * 安全说明：
 *  - 绝不输出 Authorization 头；错误信息里出现的 Basic xxx 会被脱敏。
 *  - allowSelfSigned 仅对「本次调用创建的 socket」生效，
 *    绝不使用 HttpsURLConnection.setDefaultSSLSocketFactory（那是进程级污染且无法回退）。
 *    开启后意味着接受中间人风险，仅建议用于自己掌控的局域网 NAS。
 *
 * 线程：Capacitor 的 @PluginMethod 运行在后台 HandlerThread("CapacitorPlugins")，
 *      故此处可直接做阻塞网络 IO，无需切线程；但必须设置超时，
 *      因为插件调用队列是单线程串行的，一个卡住会阻塞后续所有插件调用。
 */
@CapacitorPlugin(name = "WebDavPlugin")
class WebDavPlugin : Plugin() {

    companion object {
        /** 连接超时：过短会导致慢网络误判失败 */
        private const val CONNECT_TIMEOUT_MS = 10000
        /** 读取超时：备份文件较大时需要留足时间 */
        private const val READ_TIMEOUT_MS = 30000
        /** 上传体积上限：超过此值提示用户改用「保存到本地」，避免 Bridge 传输卡死/OOM */
        private const val MAX_UPLOAD_BYTES = 8 * 1024 * 1024
        /** 响应体读取上限：防止服务端返回超大内容把内存打爆 */
        private const val MAX_RESPONSE_BYTES = 16 * 1024 * 1024
        /** 响应头最大行数与单行长度，防御畸形响应 */
        private const val MAX_HEADER_LINES = 200
        private const val MAX_HEADER_LINE_LEN = 8 * 1024

        /** PROPFIND 请求体：部分服务器（如 Apache mod_dav）缺少 body 与 Content-Type 会返回 400 */
        private const val PROPFIND_BODY =
            "<?xml version=\"1.0\" encoding=\"utf-8\" ?>\n" +
            "<D:propfind xmlns:D=\"DAV:\"><D:prop>" +
            "<D:resourcetype/>" +
            "<D:getlastmodified/>" +
            "</D:prop></D:propfind>"

        /** 一次请求的结果 */
        private class Resp {
            var code: Int = 0
            var body: String = ""
            var location: String = ""
        }

        /** 内部异常：携带面向用户的中文提示 */
        private class WebDavException(message: String) : Exception(message)

        /**
         * 无 PluginCall 的上传入口，供 AlarmManager 唤醒的 BroadcastReceiver 复用。
         *
         * 为什么不直接调 upload(PluginCall)：
         *  闹钟唤醒时 WebView 的 JS 上下文早已不存在，构造一个假的 PluginCall 既不可靠
         *  （resolve/reject 会走 Bridge 回传，而 Bridge 此时可能未初始化完）也没必要 ——
         *  后台只需要知道成功与否，用于写日志与更新「上次同步时间」。
         *
         * 线程：调用方负责放到后台线程；此处是阻塞网络 IO。
         */
        @JvmStatic
        fun uploadDirect(base: String?, dir: String?, filename: String?, content: String?,
                         username: String?, password: String?, allowSelfSigned: Boolean): UploadResult {
            return try {
                if (content.isNullOrEmpty()) {
                    return UploadResult(false, 0, "备份内容为空")
                }
                val payload = content.toByteArray(StandardCharsets.UTF_8)
                if (payload.size > MAX_UPLOAD_BYTES) {
                    return UploadResult(false, 0, "备份文件超过 8MB")
                }
                val auth = basicHeader(username, password)
                ensureDirs(base, dir, auth, allowSelfSigned)
                // 空文件名时直接用日期命名；sanitizeName 的兜底默认名会让上层的 defaultWebDavName
                // 判断失效，因此必须先用原始参数判空，再决定是否 sanitize
                val fname = if (filename.isNullOrBlank()) defaultWebDavName() else sanitizeName(filename)
                val fileUrl = buildUrl(base, dir, fname)
                val r = exec("PUT", fileUrl, auth, allowSelfSigned, content,
                    "application/json; charset=utf-8", null)
                if (r.code in 200..299) {
                    UploadResult(true, r.code, "ok")
                } else {
                    UploadResult(false, r.code, mapStatus(r.code, "上传失败", r))
                }
            } catch (e: WebDavException) {
                UploadResult(false, 0, e.message)
            } catch (e: Exception) {
                UploadResult(false, 0, "上传失败：" + (e.message ?: ""))
            }
        }

        /**
         * 执行一次 HTTP 请求（裸 Socket 手写 HTTP/1.1）。
         *
         * 实现要点：
         *  - 每次请求新建连接并显式关闭，避免 keep-alive 复用带来的状态错乱；
         *  - 固定 Content-Length，不用 chunked（部分 WebDAV 服务端不支持 chunked PUT）；
         *  - 读响应时同时处理 Content-Length / chunked / 无body（204、304）三种情况；
         *  - 不自动跟随重定向，3xx 原样返回，便于给出「末尾斜杠是否正确」这类提示。
         */
        private fun exec(method: String, url: String, auth: String?, allowSelfSigned: Boolean,
                         body: String?, contentType: String?, extraHeaders: Array<String>?): Resp {
            val uri = try {
                URI(url)
            } catch (e: Exception) {
                throw WebDavException("服务器地址格式不正确")
            }
            val scheme = uri.scheme?.lowercase(Locale.US) ?: ""
            val https = "https" == scheme
            if (!https && "http" != scheme) {
                throw WebDavException("仅支持 http / https 地址")
            }
            val host = uri.host ?: ""
            if (host.isEmpty()) {
                throw WebDavException("服务器地址缺少域名")
            }
            var port = uri.port
            if (port <= 0) {
                port = if (https) 443 else 80
            }
            val rawPath = uri.rawPath ?: ""
            val safePath = if (rawPath.isEmpty()) "/" else rawPath
            val rawQuery = uri.rawQuery ?: ""

            var sock: Socket? = null
            try {
                sock = if (https) {
                    openTlsSocket(host, port, allowSelfSigned)
                } else {
                    Socket().also { it.connect(InetSocketAddress(host, port), CONNECT_TIMEOUT_MS) }
                }
                sock.setSoTimeout(READ_TIMEOUT_MS)
                sock.setTcpNoDelay(true)

                val payload = body?.toByteArray(StandardCharsets.UTF_8)

                val os: OutputStream = sock.getOutputStream()
                val head = StringBuilder()
                head.append(method).append(' ').append(safePath)
                head.append(if (rawQuery.isEmpty()) "" else "?$rawQuery")
                head.append(" HTTP/1.1\r\n")
                head.append("Host: ").append(host)
                if (port != (if (https) 443 else 80)) {
                    head.append(':').append(port)
                }
                head.append("\r\n")
                head.append("User-Agent: WorkTimeBackup/1.0 (Android)\r\n")
                head.append("Accept: */*\r\n")
                head.append("Connection: close\r\n")
                if (auth != null) {
                    head.append("Authorization: ").append(auth).append("\r\n")
                }
                if (extraHeaders != null) {
                    for (h in extraHeaders) {
                        val ci = h.indexOf(':')
                        if (ci > 0) {
                            head.append(h.substring(0, ci).trim()).append(": ")
                                .append(h.substring(ci + 1).trim()).append("\r\n")
                        }
                    }
                }
                if (payload != null) {
                    if (contentType != null) {
                        head.append("Content-Type: ").append(contentType).append("\r\n")
                    }
                    head.append("Content-Length: ").append(payload.size).append("\r\n")
                } else if (methodNeedsBody(method)) {
                    head.append("Content-Length: 0\r\n")
                }
                head.append("\r\n")

                os.write(head.toString().toByteArray(StandardCharsets.ISO_8859_1))
                if (payload != null && payload.isNotEmpty()) {
                    os.write(payload)
                }
                os.flush()

                return readResponse(sock)
            } catch (e: WebDavException) {
                throw e
            } catch (e: SSLException) {
                throw WebDavException("证书校验失败，如为自签名证书请勾选「允许自签名证书」")
            } catch (e: UnknownHostException) {
                throw WebDavException("无法解析服务器域名，请检查地址或网络")
            } catch (e: SocketTimeoutException) {
                throw WebDavException("连接超时，请检查网络或服务器是否可达")
            } catch (e: ConnectException) {
                throw WebDavException("连接被拒绝，服务器可能未运行或端口不通")
            } catch (e: IOException) {
                val msg = e.message ?: ""
                if (msg.contains("Cleartext")) {
                    throw WebDavException("系统阻止了明文 HTTP 请求，请改用 https 地址")
                }
                throw WebDavException("网络错误：" + msg)
            } finally {
                if (sock != null) {
                    try { sock.close() } catch (ignored: IOException) { }
                }
            }
        }

        /** PUT / PROPFIND 等即使无 body 也应显式声明 Content-Length: 0 */
        private fun methodNeedsBody(method: String): Boolean {
            val m = method.uppercase(Locale.US)
            return m == "PUT" || m == "PROPFIND" || m == "PROPPATCH" || m == "MKCOL" || m == "POST"
        }

        /** 建立 TLS 连接；allowSelfSigned 时接受任意证书（仅本次连接生效） */
        private fun openTlsSocket(host: String, port: Int, allowSelfSigned: Boolean): SSLSocket {
            val socket: SSLSocket = if (allowSelfSigned) {
                try {
                    val ctx = SSLContext.getInstance("TLS")
                    ctx.init(null, arrayOf(object : X509TrustManager {
                        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {}
                        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {}
                        override fun getAcceptedIssuers(): Array<X509Certificate> = arrayOf()
                    }), SecureRandom())
                    ctx.socketFactory.createSocket() as SSLSocket
                } catch (e: Exception) {
                    throw WebDavException("无法初始化 TLS：")
                }
            } else {
                SSLSocketFactory.getDefault().createSocket() as SSLSocket
            }
            // 裸 SSLSocket 默认不做主机名校验（那是 HttpsURLConnection 才启用的），
            // 必须显式打开，否则证书被冒用也照样握手成功。
            // allowSelfSigned 场景保持关闭，用户已明确选择信任任意证书。
            if (!allowSelfSigned) {
                try {
                    val p = socket.sslParameters
                    p.endpointIdentificationAlgorithm = "HTTPS"
                    socket.sslParameters = p
                } catch (e: Exception) {
                    // 老系统不支持 endpoint identification，退回仅信任 CA 的模式
                }
            }
            // SNI：缺失会导致部分 CDN / 坚果云返回错误证书或 404
            try {
                val p: SSLParameters = socket.sslParameters
                p.serverNames = Collections.singletonList(SNIHostName(host) as SNIServerName)
                socket.sslParameters = p
            } catch (ignored: Exception) {
                // API 24 以下无 setServerNames，跳过即可
            }
            socket.connect(InetSocketAddress(host, port), CONNECT_TIMEOUT_MS)
            socket.startHandshake()
            return socket
        }

        /** 读取并解析 HTTP/1.1 响应 */
        private fun readResponse(sock: Socket): Resp {
            val `is`: InputStream = sock.getInputStream()
            val r = Resp()

            val statusLine = readLine(`is`)
            if (statusLine.isNullOrEmpty()) {
                throw WebDavException("服务器未返回有效响应")
            }
            // 形如 "HTTP/1.1 207 Multi-Status"
            val sp1 = statusLine.indexOf(' ')
            if (sp1 < 0 || statusLine.length < sp1 + 4) {
                throw WebDavException("服务器返回了无法识别的状态行")
            }
            try {
                r.code = statusLine.substring(sp1 + 1, sp1 + 4).trim().toInt()
            } catch (e: NumberFormatException) {
                throw WebDavException("服务器返回了无法识别的状态码")
            }

            var contentLength: Long = -1
            var chunked = false
            for (i in 0 until MAX_HEADER_LINES) {
                val line = readLine(`is`)
                if (line.isNullOrEmpty()) break
                val ci = line.indexOf(':')
                if (ci <= 0) continue
                val name = line.substring(0, ci).trim()
                val value = line.substring(ci + 1).trim()
                when {
                    "Content-Length".equals(name, ignoreCase = true) -> {
                        try { contentLength = value.toLong() } catch (ignored: NumberFormatException) { }
                    }
                    "Transfer-Encoding".equals(name, ignoreCase = true) -> {
                        chunked = value.lowercase(Locale.US).contains("chunked")
                    }
                    "Location".equals(name, ignoreCase = true) -> {
                        r.location = value
                    }
                }
            }

            val raw: ByteArray = when {
                chunked -> readChunked(`is`)
                contentLength == 0L || r.code == 204 || r.code == 304 || (r.code in 100..199) -> ByteArray(0)
                contentLength > 0 -> {
                    if (contentLength > MAX_RESPONSE_BYTES) {
                        throw WebDavException("云端文件过大，请改用其他备份方式")
                    }
                    readFully(`is`, contentLength.toInt())
                }
                else -> readUntilEof(`is`)
            }
            // 显式按 UTF-8 解码：服务端可能未声明 charset
            r.body = String(raw, StandardCharsets.UTF_8)
            return r
        }

        /** 读一行（以 CRLF 结尾），返回不含行尾的字符串；EOF 返回 null */
        private fun readLine(`is`: InputStream): String? {
            val buf = ByteArrayOutputStream(128)
            var prev = -1
            var c: Int
            while (`is`.read().also { c = it } != -1) {
                if (c == '\n'.code) {
                    val b = buf.toByteArray()
                    var len = b.size
                    if (len > 0 && b[len - 1].toInt() == '\r'.code) {
                        len--
                    }
                    return String(b, 0, len, StandardCharsets.ISO_8859_1)
                }
                buf.write(c)
                if (buf.size() > MAX_HEADER_LINE_LEN) {
                    throw IOException("响应头过长")
                }
                prev = c
            }
            return if (prev == -1) null else String(buf.toByteArray(), StandardCharsets.ISO_8859_1)
        }

        private fun readFully(`is`: InputStream, len: Int): ByteArray {
            val out = ByteArrayOutputStream(Math.min(len, 8192))
            val tmp = ByteArray(8192)
            var remain = len
            while (remain > 0) {
                val n = `is`.read(tmp, 0, Math.min(tmp.size, remain))
                if (n < 0) break
                out.write(tmp, 0, n)
                remain -= n
                if (out.size() > MAX_RESPONSE_BYTES) {
                    throw IOException("响应体过大")
                }
            }
            return out.toByteArray()
        }

        /** 读取 chunked 传输编码的响应体 */
        private fun readChunked(`is`: InputStream): ByteArray {
            val out = ByteArrayOutputStream()
            while (true) {
                val sizeLine = readLine(`is`)
                if (sizeLine == null) break
                var s = sizeLine
                val semi = s.indexOf(';')
                if (semi >= 0) {
                    s = s.substring(0, semi)
                }
                s = s.trim()
                if (s.isEmpty()) continue
                val size = try {
                    s.toInt(16)
                } catch (e: NumberFormatException) {
                    throw IOException("chunked 响应格式异常")
                }
                if (size == 0) {
                    // 读掉 trailer 部分直到空行
                    while (true) {
                        val t = readLine(`is`)
                        if (t == null || t.isEmpty()) break
                    }
                    break
                }
                if (out.size() + size > MAX_RESPONSE_BYTES) {
                    throw IOException("响应体过大")
                }
                out.write(readFully(`is`, size))
                readLine(`is`)   // 消费该块后的 CRLF
            }
            return out.toByteArray()
        }

        private fun readUntilEof(`is`: InputStream): ByteArray {
            val out = ByteArrayOutputStream()
            val tmp = ByteArray(8192)
            while (true) {
                val n = `is`.read(tmp)
                if (n <= 0) break
                out.write(tmp, 0, n)
                if (out.size() > MAX_RESPONSE_BYTES) {
                    throw IOException("响应体过大")
                }
            }
            return out.toByteArray()
        }

        /**
         * 递归创建目录。逐级 MKCOL，容忍「已存在」的各种返回码。
         * 目录 URL 始终以 / 结尾，明确指向 collection。
         */
        private fun ensureDirs(base: String?, dir: String?, auth: String?, allowSelfSigned: Boolean) {
            val segs = splitPath(dir)
            if (segs.isEmpty()) return
            val dirStr = dir ?: ""
            val acc = StringBuilder()
            for (seg in segs) {
                if (acc.isNotEmpty()) acc.append('/')
                acc.append(seg)
                val dirUrl = buildUrl(base, acc.toString(), null)
                val r = exec("MKCOL", dirUrl, auth, allowSelfSigned, null, null, null)
                when (r.code) {
                    201, 200, 405 -> { /* 本级已就绪，继续下一级 */ }
                    301, 302, 307, 308 -> throw WebDavException(redirectHint(r))
                    409 -> throw WebDavException("创建目录冲突，请确认服务器地址下的父目录已存在")
                    401 -> throw WebDavException("账号或密码错误")
                    403 -> throw WebDavException("无权限创建目录：" + dirStr)
                    507 -> throw WebDavException("服务器存储空间不足")
                    else -> throw WebDavException(
                        "创建目录失败（HTTP " + r.code + "）：" + dirStr + describeServer(r))
                }
            }
        }

        /**
         * Basic 认证头。
         * 必须使用 android.util.Base64：minSdk 22，而 java.util.Base64 自 API 26 才可用。
         * 必须加 NO_WRAP：默认每 76 字符换行，服务端会判定 header 损坏。
         */
        private fun basicHeader(username: String?, password: String?): String {
            val raw = (username ?: "") + ":" + (password ?: "")
            val encoded = Base64.encodeToString(
                raw.toByteArray(StandardCharsets.UTF_8), Base64.NO_WRAP)
            return "Basic " + encoded
        }

        /**
         * 校验并规范化服务器地址（去掉末尾斜杠）。
         * 手工拼接而非 new URL(base, rel)：URL 的相对解析规则对 WebDAV 路径极易出错。
         */
        private fun normalizeBase(raw: String?): String {
            var s = (raw ?: "").trim()
            if (s.isEmpty()) throw WebDavException("请填写服务器地址")
            if (s.contains("?") || s.contains("#")) {
                throw WebDavException("服务器地址不能包含 ? 或 #")
            }
            val schemeEnd = s.indexOf("://")
            if (schemeEnd <= 0) {
                throw WebDavException("服务器地址必须以 http:// 或 https:// 开头")
            }
            val scheme = s.substring(0, schemeEnd).lowercase(Locale.US)
            if (scheme != "http" && scheme != "https") {
                throw WebDavException("仅支持 http / https 协议")
            }
            val authorityEnd = s.indexOf('/', schemeEnd + 3)
            // 拒绝把凭据内嵌进 URL（会出现在 URL 与日志里）
            if (authorityEnd >= 0 && s.substring(schemeEnd + 3, authorityEnd).indexOf('@') >= 0) {
                throw WebDavException("请勿在地址中内嵌用户名密码，请使用下方输入框填写")
            }
            while (s.endsWith("/")) {
                s = s.substring(0, s.length - 1)
            }
            if (s.length <= schemeEnd + 3) {
                throw WebDavException("服务器地址不完整")
            }
            return s
        }

        /** 切分相对目录，拒绝 . 与 .. */
        private fun splitPath(path: String?): List<String> {
            val out: MutableList<String> = ArrayList()
            if (path == null) return out
            for (seg in path.split("/")) {
                val s = seg.trim()
                if (s.isEmpty() || s == ".") continue
                if (s == "..") throw WebDavException("目录不允许包含 ..")
                out.add(s)
            }
            return out
        }

        /** 组装最终 URL：base + 目录 + 文件名；文件名传 null 时为目录 URL（以 / 结尾） */
        private fun buildUrl(base: String?, relDir: String?, filename: String?): String {
            val sb = StringBuilder(normalizeBase(base))
            for (seg in splitPath(relDir)) {
                sb.append('/').append(encodeSegment(seg))
            }
            if (filename.isNullOrEmpty()) {
                sb.append('/')
            } else {
                sb.append('/').append(encodeSegment(filename))
            }
            return sb.toString()
        }

        /** 上传文件名缺省时按日期自动生成，与本地备份命名一致：工时记录备份_YYYYMMDD_HHmm.json */
        private fun defaultWebDavName(): String {
            val fmt = SimpleDateFormat("yyyyMMdd'_'HHmm", Locale.US)
            return "工时记录备份_" + fmt.format(Date()) + ".json"
        }

        /**
         * 单个路径片段的百分号编码：只保留 unreserved 字符。
         * 已编码的 %xx 原样透传，避免 %E4 被二次编码成 %25E4。
         */
        private fun encodeSegment(seg: String): String {
            val sb = StringBuilder()
            val raw = seg.toByteArray(StandardCharsets.UTF_8)
            var i = 0
            while (i < raw.size) {
                val b = raw[i].toInt() and 0xFF
                val unreserved = (b >= 'A'.code && b <= 'Z'.code) ||
                    (b >= 'a'.code && b <= 'z'.code) ||
                    (b >= '0'.code && b <= '9'.code) ||
                    b == '-'.code || b == '.'.code || b == '_'.code || b == '~'.code
                if (unreserved) {
                    sb.append(b.toChar())
                } else if (b == '%'.code) {
                    if (i + 2 < raw.size && isHex(raw[i + 1]) && isHex(raw[i + 2])) {
                        sb.append('%').append(raw[i + 1].toInt().toChar())
                            .append(raw[i + 2].toInt().toChar())
                        i += 2
                    } else {
                        sb.append("%25")
                    }
                } else {
                    sb.append('%').append(String.format(Locale.US, "%02X", b))
                }
                i++
            }
            return sb.toString()
        }

        private fun isHex(b: Byte): Boolean {
            val v = b.toInt() and 0xFF
            return (v >= '0'.code && v <= '9'.code) ||
                (v >= 'a'.code && v <= 'f'.code) ||
                (v >= 'A'.code && v <= 'F'.code)
        }

        /** 文件名清洗：禁止路径穿越与控制字符 */
        private fun sanitizeName(name: String?): String {
            var s = (name ?: "").trim()
            s = s.replace(Regex("[\\\\/:*?\"<>|]"), "_")
            // 去掉控制字符
            val sb = StringBuilder()
            for (i in 0 until s.length) {
                val c = s[i]
                if (c.code >= 0x20 && c.code != 0x7F) sb.append(c)
            }
            s = sb.toString().trim()
            if (s.isEmpty() || s == "." || s == "..") {
                s = "worktime-backup.json"
            }
            val slash = s.lastIndexOf('/')
            if (slash >= 0) s = s.substring(slash + 1)
            if (!s.lowercase(Locale.US).endsWith(".json")) {
                s = s + ".json"
            }
            return s
        }

        private fun isRedirect(code: Int): Boolean =
            code == 301 || code == 302 || code == 307 || code == 308

        private fun redirectHint(r: Resp): String {
            val sb = StringBuilder("地址被重定向（HTTP " + r.code + "）")
            sb.append("，请确认服务器地址末尾的斜杠是否正确")
            if (r.location.isNotEmpty()) {
                sb.append("（服务器指向：").append(r.location).append("）")
            }
            return sb.toString()
        }

        private fun mapStatus(code: Int, prefix: String, r: Resp): String {
            val base = when (code) {
                400 -> "请求格式错误（服务器可能不接受该 WebDAV 方法）"
                401 -> "账号或密码错误"
                403 -> "无权限访问该路径"
                404 -> "路径不存在"
                405 -> "服务器不支持该 WebDAV 方法"
                409 -> "冲突：父目录不存在或同名资源已存在"
                412 -> "前置条件不满足"
                413 -> "文件过大"
                415 -> "服务器不支持该内容类型"
                423 -> "文件被锁定（可能被其他客户端占用）"
                507 -> "服务器存储空间不足"
                else -> if (code >= 500) {
                    "服务器错误（HTTP " + code + "），请稍后重试"
                } else {
                    prefix + "（HTTP " + code + "）"
                }
            }
            return base + describeServer(r)
        }

        /** 稳定的错误码，供 JS 分支判断 */
        private fun mapCode(code: Int): String = when {
            401 == code -> "AUTH"
            403 == code -> "FORBIDDEN"
            404 == code -> "NOT_FOUND"
            405 == code || 501 == code -> "NOT_WEBDAV"
            409 == code -> "CONFLICT"
            code >= 500 -> "SERVER"
            isRedirect(code) -> "REDIRECT"
            else -> "HTTP_" + code
        }

        /** 附上服务器返回的简短细节；脱敏并截断，绝不含请求头与凭据 */
        private fun describeServer(r: Resp?): String {
            if (r == null || r.body.isNullOrEmpty()) return ""
            var s = r.body.replace(Regex("<[^>]*>"), " ").replace(Regex("\\s+"), " ").trim()
            if (s.isEmpty()) return ""
            if (s.length > 120) s = s.substring(0, 120) + "…"
            s = s.replace(Regex("(?i)Basic\\s+[A-Za-z0-9+/=]+"), "Basic ****")
            return "（服务器：" + s + "）"
        }
    }

    /** 后台上传的结果快照（供 BroadcastReceiver 等无 PluginCall 的场景使用） */
    class UploadResult(val ok: Boolean, val status: Int, message: String?) {
        val message: String = message ?: ""
    }

    // ============================================================
    // 4. 后台定时上传（桥接）
    // ============================================================

    /**
     * 把备份内容与连接参数缓存到原生，并按「每 N 天」注册闹钟。
     *
     * 前端每次成功上传后、以及每次打卡后都会调这里刷新缓存。
     * 这样即使闹钟唤醒时App 已被系统完全杀死、原生也能独立完成上传。
     */
    @PluginMethod
    fun setAutoBackup(call: PluginCall) {
        val enabled = call.getBoolean("enabled", false)
        val days = call.getInt("days", AutoBackupScheduler.DEFAULT_DAYS)
        if (enabled != true) {
            AutoBackupScheduler.cancel(getContext())
            call.resolve()
            return
        }
        val effective = AutoBackupScheduler.schedule(
            getContext(),
            days ?: AutoBackupScheduler.DEFAULT_DAYS
        )
        val ret = JSObject()
        ret.put("enabled", true)
        ret.put("days", effective)
        call.resolve(ret)
    }

    /**
     * 缓存待上传内容 + 连接参数（不注册闹钟）。
     * 与 setAutoBackup 分开是因为「刷新缓存」远比「改闹钟频率」频繁 ——
     * 每次打卡都要缓存一次，没必要每次都去动 AlarmManager。
     */
    @PluginMethod
    fun cacheAutoPayload(call: PluginCall) {
        val content = call.getString("content", "") ?: ""
        if (content.isEmpty()) {
            call.reject("备份内容为空", "EMPTY")
            return
        }
        try {
            AutoBackupScheduler.savePayload(
                getContext(), content,
                call.getString("baseUrl", "") ?: "",
                call.getString("dir", "") ?: "",
                call.getString("filename", "") ?: "",
                call.getString("username", "") ?: "",
                call.getString("password", "") ?: "",
                call.getBoolean("allowSelfSigned", false) == true
            )
            call.resolve()
        } catch (e: Exception) {
            call.reject("缓存备份失败：" + (e.message ?: ""), "CACHE_FAILED")
        }
    }

    /** 关闭后台定时并清掉缓存（用户关掉开关、或清空 WebDAV 配置时用） */
    @PluginMethod
    fun clearAutoBackup(call: PluginCall) {
        AutoBackupScheduler.cancel(getContext())
        AutoBackupScheduler.clearPayload(getContext())
        call.resolve()
    }

    /** 查询后台定时的当前状态，供设置页展示 */
    @PluginMethod
    fun autoBackupStatus(call: PluginCall) {
        val ctx = getContext()
        val sp = AutoBackupScheduler.prefs(ctx)
        val ret = JSObject()
        ret.put("enabled", AutoBackupScheduler.isEnabled(ctx))
        ret.put("days", AutoBackupScheduler.getDays(ctx))
        ret.put("lastNativeAt", sp.getLong(AutoBackupScheduler.KEY_LAST_NATIVE, 0L))
        ret.put("lastMsg", sp.getString(AutoBackupScheduler.KEY_LAST_MSG, "") ?: "")
        ret.put("hasPayload", AutoBackupScheduler.readPayload(ctx) != null)
        call.resolve(ret)
    }

    // ============================================================
    // 1. 测试连接
    // ============================================================

    /**
     * 对目标目录发 PROPFIND（Depth: 0），用于验证地址、账号密码与 WebDAV 可用性。
     */
    @PluginMethod
    fun testConnection(call: PluginCall) {
        val base = call.getString("baseUrl", "") ?: ""
        val dir = call.getString("dir", "") ?: ""
        val username = call.getString("username", "") ?: ""
        val password = call.getString("password", "") ?: ""
        val selfSigned = call.getBoolean("allowSelfSigned", false)
        try {
            val auth = basicHeader(username, password)
            val self = selfSigned == true
            val url = buildUrl(base, dir, null)

            var r = exec("PROPFIND", url, auth, self, PROPFIND_BODY,
                "application/xml; charset=utf-8", arrayOf("Depth: 0"))

            /* 子目录还不存在是首次配置时的常态。此时直接报「路径不存在」会让用户以为配置错了，
             * 而点「立即上传」其实能自动建目录 —— 两者自相矛盾。
             * 故这里主动尝试创建后再复测一次，给出与上传一致的结果。 */
            var dirCreated = false
            if (r.code == 404 && splitPath(dir).isNotEmpty()) {
                ensureDirs(base, dir, auth, self)
                dirCreated = true
                r = exec("PROPFIND", url, auth, self, PROPFIND_BODY,
                    "application/xml; charset=utf-8", arrayOf("Depth: 0"))
            }

            when {
                r.code == 401 -> { call.reject("账号或密码错误", "AUTH"); return }
                r.code == 403 -> { call.reject("账号无该目录权限，请检查目录路径", "FORBIDDEN"); return }
                r.code == 404 -> {
                    call.reject("路径不存在。请确认服务器地址是否完整（坚果云须含 /dav/），"
                        + "也可把「子目录」留空再试", "NOT_FOUND"); return
                }
                r.code == 405 || r.code == 501 -> {
                    call.reject("服务器不支持 WebDAV（该地址可能不是 WebDAV 目录）", "NOT_WEBDAV"); return
                }
                r.code == 409 -> { call.reject("路径冲突，请检查目录名", "CONFLICT"); return }
                isRedirect(r.code) -> { call.reject(redirectHint(r), "REDIRECT"); return }
                r.code >= 500 -> {
                    call.reject("服务器错误（HTTP " + r.code + "），请稍后重试" + describeServer(r), "SERVER"); return
                }
                r.code in 200..299 -> {
                    val ret = JSObject()
                    ret.put("ok", true)
                    ret.put("status", r.code)
                    ret.put("dirCreated", dirCreated)
                    ret.put("message", if (dirCreated) "连接成功（已自动创建目录）" else "连接成功")
                    call.resolve(ret)
                    return
                }
                else -> {
                    call.reject("服务器返回异常状态 HTTP " + r.code + describeServer(r), "HTTP_" + r.code)
                }
            }
        } catch (e: WebDavException) {
            call.reject(e.message ?: "", "WEBDAV_ERROR")
        } catch (e: Exception) {
            call.reject("连接测试失败：" + (e.message ?: ""), "UNKNOWN")
        }
    }

    // ============================================================
    // 2. 上传备份
    // ============================================================

    /**
     * 先递归 MKCOL 确保目录存在，再 PUT 备份内容。
     * MKCOL 必须自顶向下逐级创建：RFC 4918 规定父目录不存在时服务器返回 409 而非代建。
     */
    @PluginMethod
    fun upload(call: PluginCall) {
        val base = call.getString("baseUrl", "") ?: ""
        val dir = call.getString("dir", "") ?: ""
        // 空文件名时直接用日期命名；不能用 sanitizeName 的兜底默认名，否则 defaultWebDavName 失效
        val rawFilename = call.getString("filename", "") ?: ""
        var filename = if (rawFilename.isBlank()) defaultWebDavName() else sanitizeName(rawFilename)
        val content = call.getString("content", "") ?: ""
        val username = call.getString("username", "") ?: ""
        val password = call.getString("password", "") ?: ""
        val selfSigned = call.getBoolean("allowSelfSigned", false)

        try {
            if (content.isEmpty()) {
                call.reject("备份内容为空", "EMPTY")
                return
            }
            val payload = content.toByteArray(StandardCharsets.UTF_8)
            if (payload.size > MAX_UPLOAD_BYTES) {
                call.reject("备份文件超过 8MB，请改用「保存到本地」", "TOO_LARGE")
                return
            }

            val auth = basicHeader(username, password)
            val self = selfSigned == true

            ensureDirs(base, dir, auth, self)

            val fileUrl = buildUrl(base, dir, filename)
            val r = exec("PUT", fileUrl, auth, self, content,
                "application/json; charset=utf-8", null)

            if (r.code in 200..299) {
                val ret = JSObject()
                ret.put("ok", true)
                ret.put("status", r.code)
                ret.put("bytes", payload.size.toLong())
                call.resolve(ret)
                return
            }
            call.reject(mapStatus(r.code, "上传失败", r), mapCode(r.code))
        } catch (e: WebDavException) {
            call.reject(e.message ?: "", "WEBDAV_ERROR")
        } catch (e: Exception) {
            call.reject("上传失败：" + (e.message ?: ""), "UNKNOWN")
        }
    }

    // ============================================================
    // 3. 下载备份
    // ============================================================

    /** GET 远端备份并返回内容。响应体固定按 UTF-8 解码（备份由本应用 PUT，均为 UTF-8）。 */
    @PluginMethod
    fun download(call: PluginCall) {
        val base = call.getString("baseUrl", "") ?: ""
        val dir = call.getString("dir", "") ?: ""
        val filename = sanitizeName(call.getString("filename", ""))
        val username = call.getString("username", "") ?: ""
        val password = call.getString("password", "") ?: ""
        val selfSigned = call.getBoolean("allowSelfSigned", false)

        try {
            val auth = basicHeader(username, password)
            val self = selfSigned == true
            val fileUrl = buildUrl(base, dir, filename)

            val r = exec("GET", fileUrl, auth, self, null, null, null)

            when {
                r.code == 404 -> { call.reject("云端还没有备份文件，请先上传一次", "NOT_FOUND"); return }
                r.code == 401 -> { call.reject("账号或密码错误", "AUTH"); return }
                r.code == 403 -> { call.reject("无权限读取该文件", "FORBIDDEN"); return }
                isRedirect(r.code) -> { call.reject(redirectHint(r), "REDIRECT"); return }
                r.code in 200..299 -> {
                    val ret = JSObject()
                    ret.put("ok", true)
                    ret.put("status", r.code)
                    ret.put("content", r.body)
                    call.resolve(ret)
                    return
                }
                else -> { call.reject(mapStatus(r.code, "下载失败", r), mapCode(r.code)) }
            }
        } catch (e: WebDavException) {
            call.reject(e.message ?: "", "WEBDAV_ERROR")
        } catch (e: Exception) {
            call.reject("下载失败：" + (e.message ?: ""), "UNKNOWN")
        }
    }

    // ============================================================
    // 4. 列举目录（供「下载恢复」自动取最新一份）
    // ============================================================

    /**
     * 对目标目录发 PROPFIND（Depth: 1），解析出其中所有文件（排除目录自身与子目录）。
     * 返回的 files 为文件名数组（已 URL 解码，可直接用于 download）。
     */
    @PluginMethod
    fun listFiles(call: PluginCall) {
        val base = call.getString("baseUrl", "") ?: ""
        val dir = call.getString("dir", "") ?: ""
        val username = call.getString("username", "") ?: ""
        val password = call.getString("password", "") ?: ""
        val selfSigned = call.getBoolean("allowSelfSigned", false)
        try {
            val auth = basicHeader(username, password)
            val self = selfSigned == true
            val url = buildUrl(base, dir, null)
            val r = exec("PROPFIND", url, auth, self, PROPFIND_BODY,
                "application/xml; charset=utf-8", arrayOf("Depth: 1"))
            when {
                r.code == 401 -> { call.reject("账号或密码错误", "AUTH"); return }
                r.code == 403 -> { call.reject("无该目录权限", "FORBIDDEN"); return }
                r.code == 404 -> { call.reject("路径不存在", "NOT_FOUND"); return }
                r.code !in 200..299 -> { call.reject(mapStatus(r.code, "列举失败", r), mapCode(r.code)); return }
            }
            val files = parsePropfindFiles(r.body)
            val ret = JSObject()
            ret.put("ok", true)
            ret.put("status", r.code)
            ret.put("files", files)
            call.resolve(ret)
        } catch (e: WebDavException) {
            call.reject(e.message ?: "", "WEBDAV_ERROR")
        } catch (e: Exception) {
            call.reject("列举失败：" + (e.message ?: ""), "UNKNOWN")
        }
    }

    /** 解析 PROPFIND 多状态响应，提取文件名与最后修改时间（排除集合/目录） */
    private fun parsePropfindFiles(xml: String): JSONArray {
        val out = JSONArray()
        try {
            val factory = DocumentBuilderFactory.newInstance()
            factory.isNamespaceAware = true
            val db = factory.newDocumentBuilder()
            val doc = db.parse(ByteArrayInputStream(xml.toByteArray(StandardCharsets.UTF_8)))
            val responses = doc.getElementsByTagNameNS("*", "response")
            for (i in 0 until responses.length) {
                val resp = responses.item(i) as Element
                val hrefs = resp.getElementsByTagNameNS("*", "href")
                if (hrefs.length == 0) continue
                val href = hrefs.item(0).textContent.trim()
                if (href.isEmpty() || href.endsWith("/")) continue
                val rt = resp.getElementsByTagNameNS("*", "resourcetype")
                if (rt.length > 0 && (rt.item(0) as Element).getElementsByTagNameNS("*", "collection").length > 0) continue
                val decoded = try { URLDecoder.decode(href, "UTF-8") } catch (e: Exception) { href }
                val name = decoded.substringAfterLast('/')
                if (name.isEmpty()) continue
                // 解析 getlastmodified（RFC 1123，如 Mon, 02 Nov 2026 09:15:00 GMT）；缺失则记为 0
                var mtime: Long = 0
                val lms = resp.getElementsByTagNameNS("*", "getlastmodified")
                if (lms.length > 0) {
                    val s = lms.item(0).textContent.trim()
                    if (s.isNotEmpty()) {
                        try {
                            val fmt = SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss zzz", Locale.US)
                            mtime = fmt.parse(s)?.time ?: 0L
                        } catch (e: Exception) { mtime = 0L }
                    }
                }
                val o = JSObject()
                o.put("name", name)
                o.put("mtime", mtime)
                out.put(o)
            }
        } catch (ignored: Exception) {
            // 解析失败则返回已收集到的部分结果
        }
        return out
    }
}
