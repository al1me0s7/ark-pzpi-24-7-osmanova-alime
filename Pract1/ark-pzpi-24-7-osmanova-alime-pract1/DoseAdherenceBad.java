import java.util.*;

// Поганий приклад оформлення коду Java (до застосування правил стилю)
public class DoseAdherenceBad
{
    public static double calc(List<int[]> d, int t)
    {
        int ok = 0; // лічильник
        int n = 0;
        try {
        for(int i=0;i<d.size();i++){
            int[] x = d.get(i);
            n++; // збільшуємо n
            if(x[0]==1 && x[1]<=t) ok++;
        }
        } catch(Exception e) {}
        if(n==0) return 0;
        double r = (ok * 100.0) / n; // відсоток
        return Math.round(r * 10.0) / 10.0;
    }

    public static String getLvl(double p)
    {
        if(p>=80) return "HIGH";
        else if(p>=50) return "MODERATE";
        else return "LOW";
    }

    public static String rep(String u, List<int[]> d) {
        double p = calc(d, 15);
        return u + ": " + p + "% (" + getLvl(p) + ")";
    }
}
