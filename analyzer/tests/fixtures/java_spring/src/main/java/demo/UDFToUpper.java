package demo;

/** 模拟 Hive UDF 插件(GenericUDF 基类不在源码内,纯语法启发式识别)。 */
public class UDFToUpper extends GenericUDF {

    public Object initialize(Object[] arguments) {
        return null;
    }

    public Object evaluate(Object[] arguments) {
        return new MailService();
    }

    public String getDisplayString(String[] children) {
        return "to_upper";
    }
}
