package demo.util;

/** 跨包工具类:供 LlmFactory 导入使用,测 import 边的 symbols 与 ref_lines。 */
public final class Texts {
    private Texts() { }

    public static String clean(String s) {
        return s == null ? "" : s.trim();
    }
}
