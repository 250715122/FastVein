package demo;

import demo.util.Texts;

/** 模拟 StarRocks 风格的 thrift RPC 服务实现(FrontendService.Iface 由 thrift 生成,不在源码内)。 */
public class FrontendServiceImpl implements FrontendService.Iface {

    public String getTableNames(String db) {
        return Texts.clean(db);
    }

    public int ping() {
        return 0;
    }

    private void internalHelper() {
    }
}
